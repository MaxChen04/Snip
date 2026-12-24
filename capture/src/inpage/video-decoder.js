// Evaluated in the capture agent's own helper page (never a captured site): decodes a recording's frames with
// WebCodecs for key frames (keyframes-agent.ts). Installs window.snipDecode. `decode` takes the demuxed chunks,
// keeps every frame as small grayscale for the analysis and the frames in `keep` as full-size JPEGs; `gray` hands
// the grayscale back a slice at a time, so no single message carries the whole recording.
() => {
  let gray = []
  window.snipDecode = {
    decode: async ({ data, chunks, codec, width, height, small, keep }) => {
      gray = []
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
      const wanted = new Set(keep)
      const kept = {}
      const pending = []
      const smallCanvas = small ? new OffscreenCanvas(small.width, small.height) : null
      const smallCtx = smallCanvas && smallCanvas.getContext("2d", { willReadFrequently: true })
      const full = new OffscreenCanvas(width, height)
      const fullCtx = full.getContext("2d")
      let index = 0
      let failure = null
      let failureName = "Error"
      let decoder = null
      let wakeDequeue = null
      try {
        decoder = new VideoDecoder({
          output: (frame) => {
            const i = index++
            try {
              if (smallCtx) {
                smallCtx.drawImage(frame, 0, 0, small.width, small.height)
                const rgba = smallCtx.getImageData(0, 0, small.width, small.height).data
                const g = new Uint8Array(small.width * small.height)
                for (let p = 0, q = 0; p < g.length; p++, q += 4) g[p] = (rgba[q] * 77 + rgba[q + 1] * 150 + rgba[q + 2] * 29) >> 8
                gray.push(g)
              }
              if (wanted.has(i)) {
                fullCtx.drawImage(frame, 0, 0, width, height)
                pending.push(full.convertToBlob({ type: "image/jpeg", quality: 0.85 }).then(async (blob) => {
                  const buf = new Uint8Array(await blob.arrayBuffer())
                  let s = ""
                  for (let k = 0; k < buf.length; k += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(k, k + 0x8000))
                  kept[i] = btoa(s)
                }))
              }
            } finally {
              frame.close()
            }
          },
          error: (e) => {
            failure = String((e && e.message) || e)
            failureName = (e && e.name) || "Error"
            const wake = wakeDequeue
            wakeDequeue = null
            if (wake) wake()
          },
        })
        decoder.configure({ codec, codedWidth: width, codedHeight: height })
        for (const c of chunks) {
          if (failure) break
          decoder.decode(new EncodedVideoChunk({ type: c.key ? "key" : "delta", timestamp: Math.round(c.ms * 1000), data: bytes.subarray(c.offset, c.offset + c.size) }))
          while (!failure && decoder.state !== "closed" && decoder.decodeQueueSize > 4) {
            await new Promise((resolve) => {
              const onDequeue = () => {
                if (wakeDequeue === onDequeue) wakeDequeue = null
                resolve()
              }
              wakeDequeue = onDequeue
              decoder.addEventListener("dequeue", onDequeue, { once: true })
            })
          }
        }
        if (!failure && decoder.state !== "closed") await decoder.flush().catch((e) => { failure = String((e && e.message) || e); failureName = (e && e.name) || "Error" })
      } finally {
        const wake = wakeDequeue
        wakeDequeue = null
        if (wake) wake()
        if (decoder && decoder.state !== "closed") {
          try { decoder.close() } catch { /* already closed */ }
        }
        await Promise.allSettled(pending)
      }
      if (failure) {
        gray = []
        throw Object.assign(new Error(failure), { name: failureName })
      }
      return { frames: index, kept }
    },

    gray: ({ from, to }) => {
      const part = gray.slice(from, to)
      const size = part.reduce((n, g) => n + g.length, 0)
      const all = new Uint8Array(size)
      let at = 0
      for (const g of part) { all.set(g, at); at += g.length }
      let s = ""
      for (let k = 0; k < all.length; k += 0x8000) s += String.fromCharCode.apply(null, all.subarray(k, k + 0x8000))
      return btoa(s)
    },

    clear: () => { gray = [] },
  }
}
