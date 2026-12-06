// Models the local model service can fetch. Every file is pinned to a Hugging Face commit and checked against its
// sha256 before the model is marked ready. Bump `version` whenever a file or the preprocessing changes: stored
// vectors carry it, and a changed version deletes the old files and fetches again.

export type ModelId = "clip-b32" | "minilm-rerank"

export interface ModelFile {
  /** Path under the model's directory and in the repository. */
  path: string
  url: string
  sha256: string
  bytes: number
}

export interface ModelSpec {
  id: ModelId
  version: string
  repo: string
  revision: string
  files: ModelFile[]
  totalBytes: number
  /** Embedding width; absent for the re-ranker, which returns one score per pair. */
  dims?: number
  enabledByDefault: boolean
}

function hf(repo: string, revision: string, files: Array<[path: string, sha256: string, bytes: number]>) {
  return files.map(([path, sha256, bytes]) => ({ path, url: `https://huggingface.co/${repo}/resolve/${revision}/${path}`, sha256, bytes }))
}

function spec(base: Omit<ModelSpec, "files" | "totalBytes">, files: Array<[string, string, number]>): ModelSpec {
  const list = hf(base.repo, base.revision, files)
  return { ...base, files: list, totalBytes: list.reduce((sum, file) => sum + file.bytes, 0) }
}

export const MODELS: Record<ModelId, ModelSpec> = {
  // The int8 exports: SNIP-29 measured these (vision 88.6 MB + text 64.1 MB); the _quantized files are slightly larger.
  "clip-b32": spec(
    { id: "clip-b32", version: "clip-b32-int8-1", repo: "Xenova/clip-vit-base-patch32", revision: "6b7c523703ae26e39be4b03774966f8571c7f523", dims: 512, enabledByDefault: false },
    [
      ["onnx/vision_model_int8.onnx", "0ab0c1b3ace708e539633af1744d5a95247fe4e14d3e08ff197ef82a6cb9bd93", 88648877],
      ["onnx/text_model_int8.onnx", "18845f2ccc35223bb7fec403383a131154b11ac0918df25cf51986df5efd3a21", 64070791],
      ["tokenizer.json", "f7f3b7af117d467b58374797691a6438d3e6b9e9cef800dfd5dced7f697a90cd", 2224119],
    ],
  ),
  "minilm-rerank": spec(
    { id: "minilm-rerank", version: "minilm-l6-int8-1", repo: "Xenova/ms-marco-MiniLM-L-6-v2", revision: "a09144355adeed5f58c8ed011d209bf8ee5a1fec", enabledByDefault: true },
    [
      ["onnx/model_int8.onnx", "a13ec391ca99f49886694e12d3e800521f36d4267d7d448c34421c541a2baf50", 23012404],
      ["tokenizer.json", "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66", 711396],
    ],
  ),
}

export const MODEL_IDS = Object.keys(MODELS) as ModelId[]

export function isModelId(value: unknown): value is ModelId {
  return typeof value === "string" && Object.hasOwn(MODELS, value)
}
