import { isGzipKey } from "../shared/types"

/**
 * The one place that knows a stored file may be gzipped: a `gzipKey` comes back unzipped unless `unzip: false`, any
 * other key untouched. Reading depends on the name alone, so every later version must keep this reader; to stop
 * writing gzip, drop "gzip" from the claim's features and nothing else (docs/storage-usage.md).
 *
 * Only `/files/*` may take `unzip: false`, for a client that `acceptsGzip`, and must send with `encodeBody: "manual"`
 * or the runtime gzips the body again. For a gzipped file `object.size`/`httpEtag` describe the compressed bytes and
 * `range` must not be passed. Never store a `contentEncoding` in R2's httpMetadata: `writeHttpMetadata` would copy it
 * onto unzipped responses.
 */
export async function getFile(bucket: R2Bucket, key: string, options?: R2GetOptions, { unzip = true } = {}) {
  const object = await bucket.get(key, options)
  if (!object) return null
  return { object, body: unzip && isGzipKey(key) ? object.body.pipeThrough(new DecompressionStream("gzip")) : object.body }
}

/** A stored file as text, or null when it is not there. */
export async function readText(bucket: R2Bucket, key: string) {
  const file = await getFile(bucket, key)
  return file ? new Response(file.body).text() : null
}

/**
 * Whether the client said it takes a gzip body. On Cloudflare the Worker sees a rewritten Accept-Encoding ("gzip, br"
 * for everyone); the client's own value is `cf.clientAcceptEncoding`, absent locally. `*`, `x-gzip` and `gzip;q=0`
 * count as no, and the file is unzipped, which every client can read.
 */
export function acceptsGzip(request: Request) {
  const value = request.cf?.clientAcceptEncoding ?? request.headers.get("accept-encoding") ?? ""
  return String(value).split(",").some((part) => {
    const [coding, ...params] = part.trim().toLowerCase().split(";").map((s) => s.trim())
    return coding === "gzip" && !params.some((p) => /^q=0(\.0{0,3})?$/.test(p))
  })
}

/**
 * One gzip member of a split styles file (shared/style-parts.ts), parsed, or null when the file or the range is
 * missing or doesn't decode: the caller then reads the full styles file instead. The file's name never matches
 * isGzipKey, so `/files/*` and getFile leave its bytes alone.
 */
export async function readStylePart<T>(bucket: R2Bucket, key: string, [offset, length]: [number, number]): Promise<T | null> {
  try {
    const object = await bucket.get(key, { range: { offset, length } })
    if (!object) return null
    return (await new Response(object.body.pipeThrough(new DecompressionStream("gzip"))).json()) as T
  } catch {
    return null
  }
}
