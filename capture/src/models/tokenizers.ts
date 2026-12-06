// Plain TypeScript ports of the two Hugging Face `tokenizers` pipelines Snip needs, read from each model's
// tokenizer.json: CLIP's byte-level BPE and BERT's WordPiece. tests/models-tokenizers.test.ts pins their ids
// against the Python `tokenizers` package.

interface TokenizerJson {
  model: { type: string; vocab: Record<string, number>; merges?: Array<string | [string, string]>; unk_token?: string; continuing_subword_prefix?: string; end_of_word_suffix?: string; max_input_chars_per_word?: number }
  added_tokens?: Array<{ id: number; content: string; special?: boolean }>
}

export interface Encoding {
  ids: number[]
  typeIds: number[]
}

function vocabId(vocab: Record<string, number>, token: string): number | undefined {
  return Object.hasOwn(vocab, token) ? vocab[token] : undefined
}

function bytesToUnicode() {
  const bytes: number[] = []
  for (let b = 33; b <= 126; b++) bytes.push(b)
  for (let b = 161; b <= 172; b++) bytes.push(b)
  for (let b = 174; b <= 255; b++) bytes.push(b)
  const chars = bytes.slice()
  let n = 0
  for (let b = 0; b < 256; b++) {
    if (!bytes.includes(b)) {
      bytes.push(b)
      chars.push(256 + n++)
    }
  }
  const map: string[] = new Array(256)
  bytes.forEach((b, i) => { map[b] = String.fromCodePoint(chars[i]) })
  return map
}

const BYTE_CHARS = bytesToUnicode()
const CLIP_SPLIT = /<\|startoftext\|>|<\|endoftext\|>|'s|'t|'re|'ve|'m|'ll|'d|[\p{L}]+|[\p{N}]|[^\s\p{L}\p{N}]+/gu
const BYTE_LEVEL_SPLIT = /'s|'t|'re|'ve|'m|'ll|'d| ?\p{L}+| ?\p{N}+| ?[^\s\p{L}\p{N}]+|\s+(?!\S)|\s+/gu

/** CLIP's tokenizer: NFC, collapsed whitespace, lowercase, CLIP's split, byte-level BPE with a "</w>" word suffix. */
export class ClipTokenizer {
  readonly bos: number
  readonly eos: number
  private readonly vocab: Record<string, number>
  private readonly ranks = new Map<string, number>()
  private readonly suffix: string
  private readonly cache = new Map<string, number[]>()

  constructor(json: TokenizerJson, readonly maxLength = 77) {
    if (json.model.type !== "BPE") throw new Error("Expected a BPE tokenizer.json")
    this.vocab = json.model.vocab
    this.suffix = json.model.end_of_word_suffix ?? ""
    for (const [i, merge] of (json.model.merges ?? []).entries()) {
      const [a, b] = typeof merge === "string" ? merge.split(" ") : merge
      this.ranks.set(`${a} ${b}`, i)
    }
    const special = (content: string) => json.added_tokens?.find(token => token.content === content)?.id ?? vocabId(this.vocab, content)
    const bos = special("<|startoftext|>"), eos = special("<|endoftext|>")
    if (bos === undefined || eos === undefined) throw new Error("tokenizer.json lacks CLIP's special tokens")
    this.bos = bos
    this.eos = eos
  }

  private bpe(word: string): number[] {
    const cached = this.cache.get(word)
    if (cached) return cached
    const parts = Array.from(word)
    parts[parts.length - 1] += this.suffix
    while (parts.length > 1) {
      let best = -1, bestRank = Infinity
      for (let i = 0; i < parts.length - 1; i++) {
        const rank = this.ranks.get(`${parts[i]} ${parts[i + 1]}`)
        if (rank !== undefined && rank < bestRank) { bestRank = rank; best = i }
      }
      if (best < 0) break
      const merged = parts[best] + parts[best + 1]
      const left = parts[best], right = parts[best + 1]
      // Merge every non-overlapping occurrence of this pair, left to right, as the reference does.
      for (let i = 0; i < parts.length - 1; i++) {
        if (parts[i] === left && parts[i + 1] === right) parts.splice(i, 2, merged)
      }
    }
    const ids = parts.map(part => vocabId(this.vocab, part) ?? this.eos)
    if (this.cache.size < 20000) this.cache.set(word, ids)
    return ids
  }

  /** Token ids without the start and end markers. */
  tokens(text: string): number[] {
    const out: number[] = []
    const normalized = text.normalize("NFC").replace(/\s+/gu, " ").toLowerCase()
    for (const piece of normalized.match(CLIP_SPLIT) ?? []) {
      if (piece === "<|startoftext|>") { out.push(this.bos); continue }
      if (piece === "<|endoftext|>") { out.push(this.eos); continue }
      for (const sub of piece.match(BYTE_LEVEL_SPLIT) ?? []) {
        const mapped = Array.from(new TextEncoder().encode(sub), b => BYTE_CHARS[b]).join("")
        out.push(...this.bpe(mapped))
      }
    }
    return out
  }

  /** Start marker, tokens truncated to fit, end marker: at most `maxLength` ids. */
  encode(text: string): number[] {
    return [this.bos, ...this.tokens(text).slice(0, this.maxLength - 2), this.eos]
  }
}

const CJK: Array<[number, number]> = [[0x4e00, 0x9fff], [0x3400, 0x4dbf], [0x20000, 0x2a6df], [0x2a700, 0x2b73f], [0x2b740, 0x2b81f], [0x2b920, 0x2ceaf], [0xf900, 0xfaff], [0x2f800, 0x2fa1f]]
const isCjk = (cp: number) => CJK.some(([lo, hi]) => cp >= lo && cp <= hi)
const isControl = (c: string) => c !== "\t" && c !== "\n" && c !== "\r" && /\p{C}/u.test(c)
const isBertWhitespace = (c: string) => c === " " || c === "\t" || c === "\n" || c === "\r" || /\p{Zs}/u.test(c)
const isPunctuation = (c: string) => /[!-\/:-@\[-`{-~]/.test(c) || /\p{P}/u.test(c)

/** BERT's uncased WordPiece: clean, pad CJK, strip accents, lowercase, split on space and punctuation. */
export class WordPieceTokenizer {
  readonly cls: number
  readonly sep: number
  readonly unk: number
  private readonly vocab: Record<string, number>
  private readonly prefix: string
  private readonly maxChars: number

  constructor(json: TokenizerJson, readonly maxLength = 256) {
    if (json.model.type !== "WordPiece") throw new Error("Expected a WordPiece tokenizer.json")
    this.vocab = json.model.vocab
    this.prefix = json.model.continuing_subword_prefix ?? "##"
    this.maxChars = json.model.max_input_chars_per_word ?? 100
    const id = (token: string) => {
      const value = vocabId(this.vocab, token)
      if (value === undefined) throw new Error(`tokenizer.json lacks ${token}`)
      return value
    }
    this.cls = id("[CLS]")
    this.sep = id("[SEP]")
    this.unk = id(json.model.unk_token ?? "[UNK]")
  }

  private normalize(text: string) {
    let out = ""
    for (const c of text) {
      const cp = c.codePointAt(0)!
      if (cp === 0 || cp === 0xfffd || isControl(c)) continue
      if (isBertWhitespace(c)) out += " "
      else if (isCjk(cp)) out += ` ${c} `
      else out += c
    }
    return out.normalize("NFD").replace(/\p{Mn}/gu, "").toLowerCase()
  }

  private words(text: string) {
    const words: string[] = []
    let current = ""
    for (const c of text) {
      if (/\p{White_Space}/u.test(c)) {
        if (current) words.push(current)
        current = ""
      } else if (isPunctuation(c)) {
        if (current) words.push(current)
        words.push(c)
        current = ""
      } else current += c
    }
    if (current) words.push(current)
    return words
  }

  private wordPiece(word: string): number[] {
    const chars = Array.from(word)
    if (chars.length > this.maxChars) return [this.unk]
    const ids: number[] = []
    let start = 0
    while (start < chars.length) {
      let end = chars.length, found: number | undefined
      while (start < end) {
        const piece = (start > 0 ? this.prefix : "") + chars.slice(start, end).join("")
        found = vocabId(this.vocab, piece)
        if (found !== undefined) break
        end--
      }
      if (found === undefined) return [this.unk]
      ids.push(found)
      start = end
    }
    return ids
  }

  tokens(text: string): number[] {
    return this.words(this.normalize(text)).flatMap(word => this.wordPiece(word))
  }

  /**
   * [CLS] a [SEP] b [SEP] within `maxLength`, truncated "longest first" as `tokenizers` does: the shorter side
   * keeps its length up to half the budget and the longer side takes the rest.
   */
  encodePair(a: string, b: string): Encoding {
    const first = this.tokens(a), second = this.tokens(b)
    const budget = this.maxLength - 3
    let n1 = first.length, n2 = second.length
    if (n1 + n2 > budget) {
      const shorter = Math.min(Math.min(n1, n2), Math.floor(budget / 2))
      if (n1 <= n2) [n1, n2] = [shorter, budget - shorter]
      else [n1, n2] = [budget - shorter, shorter]
    }
    const ids = [this.cls, ...first.slice(0, n1), this.sep, ...second.slice(0, n2), this.sep]
    const typeIds = ids.map((_, i) => (i < n1 + 2 ? 0 : 1))
    return { ids, typeIds }
  }
}
