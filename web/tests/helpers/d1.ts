import { readdir, readFile } from "node:fs/promises"
import { readdirSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { execFileSync, spawnSync } from "node:child_process"

export function migrationStatements(sql: string): string[] {
  const tokens = /--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|[a-z_][\w$]*|\S/gi
  const statements: string[] = []
  let start = 0
  let prefix: string[] = []
  let previous = ""
  let beforePrevious = ""
  for (const { 0: token, index } of sql.matchAll(tokens)) {
    if (token.startsWith("--") || token.startsWith("/*")) continue
    if (!prefix.length) start = index
    const word = token.toUpperCase()
    if (prefix.length < 3) prefix.push(word)
    const trigger = prefix[0] === "CREATE" && (prefix[1] === "TRIGGER" ||
      ((prefix[1] === "TEMP" || prefix[1] === "TEMPORARY") && prefix[2] === "TRIGGER"))
    // A trigger's body has its own semicolons; only a standalone END after one closes it.
    if (word === ";" && (!trigger || (beforePrevious === ";" && previous === "END"))) {
      const statement = sql.slice(start, index).trim()
      if (statement) statements.push(statement)
      prefix = []
    }
    beforePrevious = previous
    previous = word
  }
  if (prefix.length) statements.push(sql.slice(start).trim())
  return statements
}

/** Applies every migration in web/migrations (or those `only` picks) to a D1 database, in order. */
export async function applyMigrations(database: D1Database, only: (file: string) => boolean = () => true) {
  const dir = new URL("../../migrations/", import.meta.url)
  for (const migration of (await readdir(dir)).filter((f) => f.endsWith(".sql") && only(f)).sort()) {
    const sql = await readFile(new URL(migration, dir), "utf8")
    await database.batch(migrationStatements(sql).map((statement) => database.prepare(statement)))
  }
}

/** The engines a migration must run on: D1 (wrangler's local D1, the way the app migrates a library), stock SQLite
 * (node:sqlite, which rejects some SQL local D1 accepts) and the sqlite3 command line where it is installed. */
export const ENGINES = ["D1", "stock SQLite", "sqlite3 CLI"] as const
export type Engine = (typeof ENGINES)[number]
export const HAS_SQLITE3 = spawnSync("sqlite3", ["-version"]).status === 0

/** Applies one migration with `engine`, in one transaction, to the D1 database Miniflare keeps under `persist`. */
export async function applyMigrationWith(engine: Engine, database: D1Database, persist: string, migration: string) {
  if (engine === "D1") return applyMigrations(database, (f) => f === migration)
  const dir = join(persist, "d1/miniflare-D1DatabaseObject")
  const file = join(dir, readdirSync(dir).find((f) => f.endsWith(".sqlite") && f !== "metadata.sqlite")!)
  const text = await readFile(new URL(`../../migrations/${migration}`, import.meta.url), "utf8")
  if (engine === "sqlite3 CLI") return void execFileSync("sqlite3", ["-bail", file], { input: `BEGIN;\n${text}\nCOMMIT;\n`, stdio: ["pipe", "ignore", "pipe"] })
  const library = new DatabaseSync(file)
  try {
    library.exec("BEGIN")
    try {
      library.exec(text)
      library.exec("COMMIT")
    } catch (error) {
      library.exec("ROLLBACK")
      throw error
    }
  } finally {
    library.close()
  }
}
