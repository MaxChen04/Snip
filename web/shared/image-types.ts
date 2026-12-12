/** Image types the server accepts. SVG is excluded: it can carry script. */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"] as const
const TYPE_NAMES: Record<(typeof IMAGE_TYPES)[number], string> = { "image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WebP", "image/gif": "GIF", "image/avif": "AVIF" }
/** The accepted types as people read them: "PNG, JPEG, WebP, GIF or AVIF". */
export const IMAGE_TYPE_NAMES = IMAGE_TYPES.map((t) => TYPE_NAMES[t]).join(", ").replace(/, ([^,]+)$/, " or $1")

export type ImageType = (typeof IMAGE_TYPES)[number]

export const isImageType = (type: string) => (IMAGE_TYPES as readonly string[]).includes(type)
