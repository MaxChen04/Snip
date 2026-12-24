// Evaluated in the capture agent's own helper page (never a captured site): encodes still images into
// video with WebCodecs, in the browser the agent already runs. Installs window.snipVideo; the agent drives it
// with start, add (one image per call, in order) and finish, then muxes the chunks into a file itself.
// WebCodecs needs a secure context, which is why the helper page is served at http://localhost/.
() => {
  let encoder = null
  let size = null
  let quantizer = null
  let failure = null
  let parts = []
  let chunks = []
  let colorSpace = null
  let wakeDequeue = null

  const reset = () => {
    const current = encoder
    encoder = null
    size = null
    quantizer = null
    failure = null
    parts = []
    chunks = []
    colorSpace = null
    const wake = wakeDequeue
    wakeDequeue = null
    if (wake) wake()
    if (current && current.state !== "closed") {
      try { current.close() } catch { /* already closed */ }
    }
  }

  window.snipVideo = {
    supported: async (config) => typeof VideoEncoder === "function" && !!(await VideoEncoder.isConfigSupported(config).catch(() => null))?.supported,

    start: async ({ config, q }) => {
      reset()
      size = { width: config.width, height: config.height }
      quantizer = q
      encoder = new VideoEncoder({
        output: (chunk, metadata) => {
          if (metadata && metadata.decoderConfig && metadata.decoderConfig.colorSpace) colorSpace = metadata.decoderConfig.colorSpace
          const data = new Uint8Array(chunk.byteLength)
          chunk.copyTo(data)
          parts.push(data)
          chunks.push({ t: chunk.timestamp, k: chunk.type === "key", n: data.byteLength })
        },
        error: (e) => {
          failure = String(e && e.message || e)
          const wake = wakeDequeue
          wakeDequeue = null
          if (wake) wake()
        },
      })
      try {
        encoder.configure(config)
      } catch (e) {
        reset()
        throw e
      }
    },

    // timestamp in microseconds. Images of another size are scaled to the recording's size. `crop`, in image
    // pixels, takes just that part of the image.
    add: async ({ image, mime, timestamp, key, crop }) => {
      if (failure) throw new Error(failure)
      if (!encoder || encoder.state === "closed") throw new Error("Encoder is closed")
      const blob = await (await fetch(`data:${mime};base64,${image}`)).blob()
      const resize = { resizeWidth: size.width, resizeHeight: size.height, resizeQuality: "medium" }
      const bitmap = crop ? await createImageBitmap(blob, crop.x, crop.y, crop.width, crop.height, resize) : await createImageBitmap(blob, resize)
      let frame = null
      try {
        if (failure) throw new Error(failure)
        if (!encoder || encoder.state === "closed") throw new Error("Encoder is closed")
        frame = new VideoFrame(bitmap, { timestamp })
        bitmap.close()
        const options = { keyFrame: key }
        if (quantizer != null) options.vp9 = { quantizer }
        encoder.encode(frame, options)
      } finally {
        frame?.close()
        bitmap.close()
      }
      // Keep at most a few frames queued, so a slow encoder can't pile up decoded images.
      while (!failure && encoder && encoder.state !== "closed" && encoder.encodeQueueSize > 3) {
        await new Promise((resolve) => {
          const onDequeue = () => {
            if (wakeDequeue === onDequeue) wakeDequeue = null
            resolve()
          }
          wakeDequeue = onDequeue
          encoder.addEventListener("dequeue", onDequeue, { once: true })
        })
      }
      if (failure) throw new Error(failure)
    },

    finish: async () => {
      if (!encoder) throw new Error("Encoder is closed")
      try {
        if (!failure && encoder.state !== "closed") await encoder.flush()
        if (encoder.state !== "closed") encoder.close()
        if (failure) throw new Error(failure)
        const url = await new Promise((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(reader.result)
          reader.onerror = () => reject(reader.error)
          reader.readAsDataURL(new Blob(parts))
        })
        return { data: url.slice(url.indexOf(",") + 1), chunks, colorSpace }
      } finally {
        reset()
      }
    },

    abort: () => {
      reset()
    },
  }
}
