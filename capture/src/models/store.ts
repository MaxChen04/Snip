// Model files on disk: fetched on demand into <dir>/<id>/, resumable, checked against the registry's sha256
// before a model counts as ready. <dir>/state.json remembers which models are on, so a download resumes after a
// restart and a model the user turned off stays off. An enabled model that fails retries with backoff.
import { createHash } from "node:crypto"
import { EventEmitter } from "node:events"
import { createReadStream } from "node:fs"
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
  /** The version whose partial files are on disk, so a version bump can discard them. */
  downloadingVersion?: string
  error?: string
  controller?: AbortController
  run?: Promise<void>
  retryTimer?: NodeJS.Timeout
  failures: number
  /** Checksum failures since the user last turned the model on; automatic retries stop after a few. */
  checksumFailures: number
  /** Whether this launch has already refetched the model because its files would not load. */
  refetched: boolean
  op: Promise<unknown>
}

interface SavedState {
  models?: Record<string, { enabled?: boolean; ready?: string; downloading?: string }>
}

export interface StoreOptions {
  dir: string
  specs?: Partial<Record<ModelId, ModelSpec>>
  fetch?: typeof globalThis.fetch
  /** Called after a model stops serving and before its files are deleted, so its sessions can be released. */
  onUnload?: (id: ModelId) => Promise<void> | void
  progressIntervalMs?: number
  /** Waits before each retry of an enabled model that failed; the last one repeats. */
  retryDelaysMs?: number[]
  /** A download that receives no bytes for this long is abandoned (and retried). */
  stallMs?: number
}

class StallError extends Error {}
class ChecksumError extends Error {}
const MAX_CHECKSUM_FAILURES = 3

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
  private closed = false
  /** False until init() has read the saved state; the API refuses work until then. */
  initialized = false

  constructor(private readonly options: StoreOptions) {
    super()
    this.fetch = options.fetch ?? globalThis.fetch
    const specs = options.specs ?? MODELS
    for (const spec of Object.values(specs)) {
      if (spec) this.entries.set(spec.id, { spec, state: "off", received: 0, enabled: spec.enabledByDefault, failures: 0, checksumFailures: 0, refetched: false, op: Promise.resolve() })
    }
  }

  dirFor(id: ModelId) {
    return path.join(this.options.dir, id)
  }

  has(id: string): id is ModelId {
    return this.entries.has(id as ModelId)
  }

  isReady(id: ModelId) {
    return this.entries.get(id)?.state === "ready"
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

  /** Reports the models' status. Silent until init() has read the saved state: before that every model reads "off". */
  private changed(immediate = true) {
    if (!this.initialized) return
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

  /** Writes state.json. A failed write rejects this call only; the next one still runs. */
  private save() {
    const state: SavedState = {
      models: Object.fromEntries([...this.entries].map(([id, e]) => [id, { enabled: e.enabled, ...(e.readyVersion ? { ready: e.readyVersion } : {}), ...(e.downloadingVersion ? { downloading: e.downloadingVersion } : {}) }])),
    }
    const file = path.join(this.options.dir, "state.json")
    const write = this.saving.catch(() => {}).then(async () => {
      await fs.mkdir(this.options.dir, { recursive: true })
      await fs.writeFile(`${file}.tmp`, JSON.stringify(state) + "\n", { mode: 0o600 })
      await fs.rename(`${file}.tmp`, file)
    })
    this.saving = write
    return write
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
    try {
      let saved: SavedState = {}
      try {
        saved = JSON.parse(await fs.readFile(path.join(this.options.dir, "state.json"), "utf8"))
      } catch {}
      for (const [id, entry] of this.entries) {
        const record = saved.models?.[id]
        if (typeof record?.enabled === "boolean") entry.enabled = record.enabled
        const current = record?.ready === entry.spec.version
        const stale = (record?.ready && !current) || (record?.downloading && record.downloading !== entry.spec.version)
        if (!entry.enabled || stale) await fs.rm(this.dirFor(id), { recursive: true, force: true })
        if (entry.enabled && current && (await this.complete(entry))) {
          entry.state = "ready"
          entry.readyVersion = entry.spec.version
        } else if (entry.enabled) this.download(entry)
      }
      await this.save()
    } catch (error) {
      const message = `Couldn’t open the models folder (${error instanceof Error ? error.message : String(error)}).`
      for (const entry of this.entries.values()) {
        if (entry.enabled && entry.state !== "downloading") Object.assign(entry, { state: "error", error: message })
      }
    } finally {
      this.initialized = true
      this.changed()
    }
  }

  private scheduleRetry(entry: Entry) {
    const delays = this.options.retryDelaysMs ?? [10_000, 30_000, 120_000, 600_000, 1_800_000]
    if (this.closed || !entry.enabled || !delays.length) return
    clearTimeout(entry.retryTimer)
    const delay = delays[Math.min(entry.failures - 1, delays.length - 1)]
    entry.retryTimer = setTimeout(() => {
      entry.retryTimer = undefined
      void this.serial(entry, async () => {
        if (entry.enabled && entry.state === "error" && !this.closed) this.download(entry)
      })
    }, delay)
    entry.retryTimer.unref()
  }

  private fail(entry: Entry, message: string, { retry = true } = {}) {
    entry.state = "error"
    entry.error = message
    entry.failures++
    this.changed()
    if (retry) this.scheduleRetry(entry)
  }

  private download(entry: Entry) {
    if (entry.controller) return
    clearTimeout(entry.retryTimer)
    entry.retryTimer = undefined
    const controller = new AbortController()
    const { signal } = controller
    entry.controller = controller
    entry.state = "downloading"
    entry.error = undefined
    entry.readyVersion = undefined
    entry.downloadingVersion = entry.spec.version
    entry.received = 0
    this.changed()
    entry.run = (async () => {
      const dir = this.dirFor(entry.spec.id)
      try {
        await this.save()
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
            entry.checksumFailures++
            throw new ChecksumError(`${file.path} failed its checksum and was deleted.`)
          }
          await fs.rename(`${target}.part`, target)
        }
        signal.throwIfAborted()
        entry.readyVersion = entry.spec.version
        entry.downloadingVersion = undefined
        entry.failures = 0
        await this.save()
        signal.throwIfAborted()
        entry.state = "ready"
        this.changed()
      } catch (error) {
        if (signal.aborted) return
        // Repeated checksum failures are not a network blip: wait for Retry or the next launch.
        const giveUp = error instanceof ChecksumError && entry.checksumFailures >= MAX_CHECKSUM_FAILURES
        this.fail(entry, error instanceof Error ? error.message : String(error), { retry: !giveUp })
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
    const stallMs = this.options.stallMs ?? 60_000
    const stall = new AbortController()
    let timer: NodeJS.Timeout | undefined
    const arm = () => {
      clearTimeout(timer)
      timer = setTimeout(() => stall.abort(new StallError()), stallMs)
      timer.unref()
    }
    const both = AbortSignal.any([signal, stall.signal])
    const stalled = () => new Error(`The download stalled (no data for ${Math.round(stallMs / 1000)} s).`)
    arm()
    try {
      let response: Response
      try {
        response = await this.fetch(file.url, { signal: both, redirect: "follow", headers: have ? { range: `bytes=${have}-` } : {} })
      } catch (error) {
        signal.throwIfAborted()
        if (stall.signal.aborted) throw stalled()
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
      try {
        // A chunk counts as received once it is in the partial file, so progress never runs ahead of what a resume
        // (or a cancel's cleanup) finds on disk.
        await pipeline(
          Readable.fromWeb(response.body as import("node:stream/web").ReadableStream),
          async function (source: AsyncIterable<Buffer>) {
            const out = await fs.open(part, have ? "a" : "w")
            try {
              for await (const chunk of source) {
                arm()
                written += chunk.length
                if (written > file.bytes) throw new Error(`${file.path} is larger than expected.`)
                for (let at = 0; at < chunk.length;) at += (await out.write(chunk, at)).bytesWritten
                // A cancel during the write has already reset the progress; it must not count this chunk.
                both.throwIfAborted()
                entry.received += chunk.length
                store.changed(false)
              }
            } finally {
              await out.close()
            }
          },
          { signal: both },
        )
      } catch (error) {
        signal.throwIfAborted()
        if (stall.signal.aborted) throw stalled()
        throw error
      }
      if (written !== file.bytes) throw new Error(`${file.path} ended early.`)
    } finally {
      clearTimeout(timer)
    }
  }

  private async stopDownload(entry: Entry) {
    clearTimeout(entry.retryTimer)
    entry.retryTimer = undefined
    entry.controller?.abort()
    await entry.run?.catch(() => {})
  }

  /** Turns a model on: fetches it (resuming partial files) unless it is ready or already on its way. */
  enable(id: ModelId) {
    const entry = this.entries.get(id)!
    return this.serial(entry, async () => {
      entry.enabled = true
      entry.failures = 0
      entry.checksumFailures = 0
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

  /** Turns a model off: stops serving it at once, then stops any download, frees its sessions and deletes its files. */
  disable(id: ModelId) {
    const entry = this.entries.get(id)!
    return this.serial(entry, () => this.turnOff(entry))
  }

  private async turnOff(entry: Entry) {
    Object.assign(entry, { enabled: false, state: "off", received: 0, error: undefined, readyVersion: undefined, downloadingVersion: undefined, failures: 0 })
    this.changed()
    await this.stopDownload(entry)
    await this.options.onUnload?.(entry.spec.id)
    await fs.rm(this.dirFor(entry.spec.id), { recursive: true, force: true })
    await this.save()
    return this.statusOf(entry)
  }

  /**
   * A ready model whose files would not load. It stops serving at once. If its files no longer match the registry
   * they are deleted and fetched again, at most once per launch; if they match, refetching cannot help, so the
   * model stays in error with the load message until the user retries.
   */
  reportBroken(id: ModelId, message: string) {
    const entry = this.entries.get(id)!
    if (entry.state !== "ready") return false
    entry.state = "error"
    entry.error = `${id} wouldn’t load: ${message}`
    this.changed()
    void this.serial(entry, async () => {
      if (entry.state !== "error" || !entry.enabled) return
      await this.options.onUnload?.(id)
      if ((await this.intact(entry)) || entry.refetched) return
      entry.refetched = true
      entry.failures++
      await fs.rm(this.dirFor(id), { recursive: true, force: true })
      entry.readyVersion = undefined
      await this.save().catch(() => {})
      this.download(entry)
    })
    return true
  }

  private async intact(entry: Entry) {
    for (const file of entry.spec.files) {
      try {
        if ((await sha256(path.join(this.dirFor(entry.spec.id), file.path))) !== file.sha256) return false
      } catch {
        return false
      }
    }
    return true
  }

  /** Stops downloads for shutdown, keeping partial files so the next start resumes them. */
  async close() {
    this.closed = true
    if (this.progressTimer) clearTimeout(this.progressTimer)
    await Promise.all([...this.entries.values()].map(entry => this.stopDownload(entry)))
    await this.saving.catch(() => {})
  }
}
