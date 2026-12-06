// Model files on disk: fetched on demand into <dir>/<id>/, resumable, checked against the registry's sha256
// before a model counts as ready. <dir>/state.json remembers which models are on, so a download resumes after a
// restart and a model the user turned off stays off.
import { createHash } from "node:crypto"
import { EventEmitter } from "node:events"
import { createReadStream, createWriteStream } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { MODELS, type ModelId, type ModelSpec } from "./registry"

export type ModelState = "off" | "downloading" | "verifying" | "ready" | "error"

export interface ModelStatus {
  state: ModelState
  received: number
  total: number
  error?: string
  version: string
  dims?: number
}

interface Entry {
  spec: ModelSpec
  state: ModelState
  received: number
  enabled: boolean
  readyVersion?: string
  error?: string
  controller?: AbortController
  run?: Promise<void>
  op: Promise<unknown>
}

interface SavedState {
  models?: Record<string, { enabled?: boolean; ready?: string }>
}

export interface StoreOptions {
  dir: string
  specs?: Partial<Record<ModelId, ModelSpec>>
  fetch?: typeof globalThis.fetch
  /** Called before a model's files are deleted, so its sessions can be released. */
  onUnload?: (id: ModelId) => Promise<void> | void
  progressIntervalMs?: number
}

async function sizeOf(file: string) {
  try {
    return (await fs.stat(file)).size
  } catch {
    return null
  }
}

async function sha256(file: string) {
  const hash = createHash("sha256")
  await pipeline(createReadStream(file), hash)
  return hash.digest("hex")
}

export class ModelStore extends EventEmitter {
  private readonly entries = new Map<ModelId, Entry>()
  private readonly fetch: typeof globalThis.fetch
  private lastProgress = 0
  private progressTimer: NodeJS.Timeout | null = null
  private saving: Promise<void> = Promise.resolve()

  constructor(private readonly options: StoreOptions) {
    super()
    this.fetch = options.fetch ?? globalThis.fetch
    const specs = options.specs ?? MODELS
    for (const spec of Object.values(specs)) {
      if (spec) this.entries.set(spec.id, { spec, state: "off", received: 0, enabled: spec.enabledByDefault, op: Promise.resolve() })
    }
  }

  dirFor(id: ModelId) {
    return path.join(this.options.dir, id)
  }

  has(id: string): id is ModelId {
    return this.entries.has(id as ModelId)
  }

  status(): Record<string, ModelStatus> {
    return Object.fromEntries([...this.entries].map(([id, e]) => [id, this.statusOf(e)]))
  }

  statusOf(entry: Entry | ModelId): ModelStatus {
    const e = typeof entry === "string" ? this.entries.get(entry)! : entry
    return {
      state: e.state,
      received: e.state === "off" ? 0 : e.state === "ready" ? e.spec.totalBytes : e.received,
      total: e.spec.totalBytes,
      ...(e.error && e.state === "error" ? { error: e.error } : {}),
      version: e.spec.version,
      ...(e.spec.dims ? { dims: e.spec.dims } : {}),
    }
  }

  private changed(immediate = true) {
    const now = Date.now()
    const interval = this.options.progressIntervalMs ?? 200
    if (immediate || now - this.lastProgress >= interval) {
      if (this.progressTimer) clearTimeout(this.progressTimer)
      this.progressTimer = null
      this.lastProgress = now
      this.emit("change", this.status())
    } else if (!this.progressTimer) {
      this.progressTimer = setTimeout(() => this.changed(true), interval - (now - this.lastProgress))
      this.progressTimer.unref()
    }
  }

  private save() {
    const state: SavedState = { models: Object.fromEntries([...this.entries].map(([id, e]) => [id, { enabled: e.enabled, ...(e.readyVersion ? { ready: e.readyVersion } : {}) }])) }
    const file = path.join(this.options.dir, "state.json")
    this.saving = this.saving.then(async () => {
      await fs.mkdir(this.options.dir, { recursive: true })
      await fs.writeFile(`${file}.tmp`, JSON.stringify(state) + "\n", { mode: 0o600 })
      await fs.rename(`${file}.tmp`, file)
    })
    return this.saving
  }

  private serial<T>(entry: Entry, work: () => Promise<T>): Promise<T> {
    const result = entry.op.then(work, work)
    entry.op = result.catch(() => {})
    return result
  }

  private async complete(entry: Entry) {
    for (const file of entry.spec.files) {
      if ((await sizeOf(path.join(this.dirFor(entry.spec.id), file.path))) !== file.bytes) return false
    }
    return true
  }

  /** Reads the saved state, keeps verified models ready, and resumes every enabled model that isn't. */
  async init() {
    let saved: SavedState = {}
    try {
      saved = JSON.parse(await fs.readFile(path.join(this.options.dir, "state.json"), "utf8"))
    } catch {}
    for (const [id, entry] of this.entries) {
      const record = saved.models?.[id]
      if (typeof record?.enabled === "boolean") entry.enabled = record.enabled
      const current = record?.ready === entry.spec.version
      if (!entry.enabled || (record?.ready && !current)) await fs.rm(this.dirFor(id), { recursive: true, force: true })
      if (entry.enabled && current && (await this.complete(entry))) {
        entry.state = "ready"
        entry.readyVersion = entry.spec.version
      } else if (entry.enabled) this.download(entry)
    }
    await this.save()
    this.changed()
  }

  private download(entry: Entry) {
    if (entry.controller) return
    const controller = new AbortController()
    const { signal } = controller
    entry.controller = controller
    entry.state = "downloading"
    entry.error = undefined
    entry.readyVersion = undefined
    entry.received = 0
    this.changed()
    entry.run = (async () => {
      const dir = this.dirFor(entry.spec.id)
      try {
        await fs.mkdir(dir, { recursive: true })
        let done = 0
        for (const file of entry.spec.files) {
          const target = path.join(dir, file.path)
          await fs.mkdir(path.dirname(target), { recursive: true })
          if ((await sizeOf(target)) !== file.bytes) await this.fetchFile(entry, file, `${target}.part`, done, signal)
          done += file.bytes
          entry.received = done
        }
        entry.state = "verifying"
        this.changed()
        for (const file of entry.spec.files) {
          const target = path.join(dir, file.path)
          if ((await sizeOf(target)) === file.bytes) continue
          const digest = await sha256(`${target}.part`)
          signal.throwIfAborted()
          if (digest !== file.sha256) {
            await fs.rm(`${target}.part`, { force: true })
            throw new Error(`${file.path} failed its checksum and was deleted. Try again.`)
          }
          await fs.rename(`${target}.part`, target)
        }
        signal.throwIfAborted()
        entry.state = "ready"
        entry.readyVersion = entry.spec.version
        await this.save()
        this.changed()
      } catch (error) {
        if (signal.aborted) return
        entry.state = "error"
        entry.error = error instanceof Error ? error.message : String(error)
        this.changed()
      } finally {
        if (entry.controller === controller) entry.controller = undefined
      }
    })()
  }

  private async fetchFile(entry: Entry, file: ModelSpec["files"][number], part: string, done: number, signal: AbortSignal) {
    let have = (await sizeOf(part)) ?? 0
    if (have > file.bytes) {
      await fs.rm(part, { force: true })
      have = 0
    }
    entry.received = done + have
    this.changed()
    if (have === file.bytes) return
    let response: Response
    try {
      response = await this.fetch(file.url, { signal, redirect: "follow", headers: have ? { range: `bytes=${have}-` } : {} })
    } catch (error) {
      signal.throwIfAborted()
      throw new Error(`Couldn’t reach the download server (${error instanceof Error ? error.message : "network error"}).`)
    }
    if (have && response.status === 206 && response.headers.get("content-range")?.startsWith(`bytes ${have}-`)) {
      // Resume: append to the partial file.
    } else if (response.status === 200) {
      have = 0
    } else {
      await response.body?.cancel().catch(() => {})
      throw new Error(`Download failed (HTTP ${response.status}).`)
    }
    if (!response.body) throw new Error("Download failed (empty response).")
    entry.received = done + have
    let written = have
    const store = this
    await pipeline(
      Readable.fromWeb(response.body as import("node:stream/web").ReadableStream),
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          written += chunk.length
          if (written > file.bytes) throw new Error(`${file.path} is larger than expected.`)
          entry.received += chunk.length
          store.changed(false)
          yield chunk
        }
      },
      createWriteStream(part, { flags: have ? "a" : "w" }),
      { signal },
    )
    if (written !== file.bytes) throw new Error(`${file.path} ended early. Try again to resume.`)
  }

  private async stopDownload(entry: Entry) {
    entry.controller?.abort()
    await entry.run?.catch(() => {})
  }

  /** Turns a model on: fetches it (resuming partial files) unless it is ready or already on its way. */
  enable(id: ModelId) {
    const entry = this.entries.get(id)!
    return this.serial(entry, async () => {
      entry.enabled = true
      await this.save()
      if (entry.state !== "ready" && !entry.controller) this.download(entry)
      return this.statusOf(entry)
    })
  }

  /** Stops a download and deletes its partial files. A ready model is left alone. */
  cancel(id: ModelId) {
    const entry = this.entries.get(id)!
    return this.serial(entry, async () => {
      if (entry.state === "ready") return this.statusOf(entry)
      return this.turnOff(entry)
    })
  }

  /** Turns a model off: stops any download, frees its sessions and deletes its files. */
  disable(id: ModelId) {
    const entry = this.entries.get(id)!
    return this.serial(entry, () => this.turnOff(entry))
  }

  private async turnOff(entry: Entry) {
    await this.stopDownload(entry)
    await this.options.onUnload?.(entry.spec.id)
    await fs.rm(this.dirFor(entry.spec.id), { recursive: true, force: true })
    Object.assign(entry, { enabled: false, state: "off", received: 0, error: undefined, readyVersion: undefined })
    await this.save()
    this.changed()
    return this.statusOf(entry)
  }

  /** Stops downloads for shutdown, keeping partial files so the next start resumes them. */
  async close() {
    if (this.progressTimer) clearTimeout(this.progressTimer)
    await Promise.all([...this.entries.values()].map(entry => this.stopDownload(entry)))
    await this.saving.catch(() => {})
  }
}
