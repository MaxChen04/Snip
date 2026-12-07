import american10 from "wordlist-english/american-words-10.json"
import american20 from "wordlist-english/american-words-20.json"
import american35 from "wordlist-english/american-words-35.json"
import british10 from "wordlist-english/british-words-10.json"
import british20 from "wordlist-english/british-words-20.json"
import british35 from "wordlist-english/british-words-35.json"
import english10 from "wordlist-english/english-words-10.json"
import english20 from "wordlist-english/english-words-20.json"
import english35 from "wordlist-english/english-words-35.json"
import { DESIGN_WORD_SET } from "./design-words"
import { TAG_WORDS } from "./page-tags"

// Words search never reads as a misspelling. A word the user typed that is a real word is the word they meant, even
// when the library holds none of it and holds a word one letter away: "black" is not a typo for "back".
// Real words are SCOWL's common English (sizes 10 to 35, about 40,000 words with American and British spellings),
// plus the look words the look route understands and the page-type words.

const COMMON = [english10, english20, english35, american10, american20, american35, british10, british20, british35]

let words: Set<string> | null = null

/** Whether a typed word (lower case) is a real word rather than a misspelling. */
export function isKnownWord(word: string) {
  words ??= new Set(COMMON.flat())
  return words.has(word) || DESIGN_WORD_SET.has(word) || Object.hasOwn(TAG_WORDS, word)
}
