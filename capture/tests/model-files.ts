import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { MODELS, type ModelId } from "../src/models/registry"

const cacheDir = process.env.SNIP_TEST_MODELS_DIR ?? path.join(os.homedir(), ".cache", "snip-test-models")

/**
 * A model file the registry pins, fetched from its pinned URL into a local cache on first use and checked against the
 * pinned size and sha256. Model data (tokenizers, weights) stays out of the repository; a test that needs it fails,
 * rather than skips, when the file can't be fetched.
 */
export async function modelFile(id: ModelId, file = "tokenizer.json"): Promise<string> {
  const pinned = MODELS[id].files.find(f => f.path === file)
  if (!pinned) throw new Error(`${id} pins no ${file}`)
  const target = path.join(cacheDir, `${pinned.sha256}-${path.basename(file)}`)
  if (await fs.stat(target).then(s => s.size === pinned.bytes, () => false)) return target
  let failure: unknown
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(pinned.url)
      if (!res.ok) throw new Error(`${pinned.url}: HTTP ${res.status}`)
      const data = Buffer.from(await res.arrayBuffer())
      const sha = createHash("sha256").update(data).digest("hex")
      if (data.length !== pinned.bytes || sha !== pinned.sha256) throw new Error(`${pinned.url}: got ${data.length} bytes, sha256 ${sha}`)
      await fs.mkdir(cacheDir, { recursive: true })
      const temp = `${target}.${process.pid}.tmp`
      await fs.writeFile(temp, data)
      await fs.rename(temp, target)
      return target
    } catch (error) {
      failure = error
      await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)))
    }
  }
  throw new Error(`could not fetch ${id}/${file} for the test: ${failure}`)
}
