// Evaluated in the captured page, scrolled to the top after the full-page screenshot: every element that shows an image, icon,
// video or animation, with the URL it shows, its rendered box in document CSS px and the section of `cuts` it sits in. Open
// shadow roots are walked too. Inline SVG is serialised with same-document <use> symbols resolved. Elements drawn by CSS alone
// (an icon-font glyph, a small painted shape inside a control) are returned as boxes, for Node to crop from the screenshot.
({ cuts, maxElements, maxSvgBytes, maxDataUrl }) => {
  const roots = [document]
  const seenRoots = new Set()
  const walk = (root) => {
    for (const el of root.querySelectorAll("*")) {
      if (el.shadowRoot && !seenRoots.has(el.shadowRoot)) {
        seenRoots.add(el.shadowRoot)
        roots.push(el.shadowRoot)
        walk(el.shadowRoot)
      }
    }
  }
  walk(document)
  const all = (selector) => roots.flatMap((r) => [...r.querySelectorAll(selector)])
  const abs = (u) => {
    try {
      return new URL(u, document.baseURI).href
    } catch {
      return null
    }
  }
  const box = (el) => {
    const r = el.getBoundingClientRect()
    return [Math.round(r.left + scrollX), Math.round(r.top + scrollY), Math.round(r.width), Math.round(r.height)]
  }
  const shown = (el, rect) => {
    if (rect[2] < 1 || rect[3] < 1) return false
    const cs = getComputedStyle(el)
    return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0.01
  }
  const sectionAt = (rect) => {
    const mid = rect[1] + rect[3] / 2
    const i = cuts.findIndex((c) => mid >= c.y && mid < c.y + c.height)
    return i < 0 ? null : i
  }
  const up = (n) => n.parentElement || (n.getRootNode && n.getRootNode().host) || null
  const closest = (el, selector) => {
    for (let n = el; n; n = up(n)) if (n.matches && n.matches(selector)) return n
    return null
  }
  const homeHref = (a) => {
    try {
      const u = new URL(a.href, document.baseURI)
      return u.origin === location.origin && (u.pathname === "/" || u.pathname === "") && !u.hash
    } catch {
      return false
    }
  }
  const context = (el) => {
    const link = closest(el, "a[href]")
    return {
      chrome: closest(el, "header, nav, footer, [role=banner], [role=navigation], [role=contentinfo]") ? 1 : 0,
      home: link && homeHref(link) ? 1 : 0,
      words: [typeof el.className === "string" ? el.className : el.getAttribute("class") || "", el.id || "", link ? link.getAttribute("aria-label") || "" : ""].join(" ").slice(0, 200),
    }
  }
  const label = (el) => (el.getAttribute("alt") || el.getAttribute("aria-label") || el.getAttribute("title") || "").replace(/\s+/g, " ").trim().slice(0, 300) || null
  const items = []
  const push = (el, item) => {
    // A page can't make the list, or one data: URL in it, larger than Node will ever keep.
    if (items.length >= maxElements || (item.url && item.url.startsWith("data:") && item.url.length > maxDataUrl)) return
    const rect = box(el)
    items.push({ ...item, rect, visible: shown(el, rect), section: sectionAt(rect), alt: item.alt === undefined ? label(el) : item.alt, ...context(el) })
  }
  const srcsetUrls = (s) => (s || "").split(/,\s+/).map((part) => abs(part.trim().split(/\s+/)[0] || "")).filter(Boolean)

  for (const img of all("img")) {
    const picture = img.parentElement && img.parentElement.tagName === "PICTURE" ? img.parentElement : null
    const candidates = [...srcsetUrls(img.getAttribute("srcset")), ...(picture ? [...picture.querySelectorAll("source")].flatMap((s) => srcsetUrls(s.getAttribute("srcset"))) : [])]
    push(img, { kind: "img", url: img.currentSrc || img.src || null, candidates, natural: [img.naturalWidth, img.naturalHeight] })
  }
  for (const input of all("input[type=image]")) push(input, { kind: "img", url: abs(input.getAttribute("src") || ""), candidates: [], natural: [0, 0] })
  for (const v of all("video")) {
    const sources = [...v.querySelectorAll("source")].map((s) => abs(s.getAttribute("src") || "")).filter(Boolean)
    push(v, { kind: "video", url: v.currentSrc || v.src || sources[0] || null, poster: v.poster ? abs(v.getAttribute("poster")) : null, natural: [v.videoWidth, v.videoHeight], alt: label(v) })
  }
  for (const o of all("object[data], embed[src], lottie-player, dotlottie-player, dotlottie-wc, rive-player")) {
    push(o, { kind: "embed", url: abs(o.getAttribute("data") || o.getAttribute("src") || "") })
  }
  let svgBytes = 0
  for (const svg of all("svg")) {
    if (up(svg) && closest(up(svg), "svg")) continue
    const rect = box(svg)
    if (rect[2] < 4 || rect[3] < 4) continue
    let markup = null
    try {
      const copy = svg.cloneNode(true)
      for (const use of copy.querySelectorAll("use")) {
        const href = use.getAttribute("href") || use.getAttribute("xlink:href") || ""
        const symbol = href.startsWith("#") ? (svg.getRootNode().getElementById ? svg.getRootNode().getElementById(href.slice(1)) : document.getElementById(href.slice(1))) || document.getElementById(href.slice(1)) : null
        if (!symbol) continue
        const g = document.createElementNS("http://www.w3.org/2000/svg", "g")
        for (const child of symbol.childNodes) g.appendChild(child.cloneNode(true))
        for (const attr of ["x", "y", "transform", "fill", "stroke", "class"]) if (use.getAttribute(attr)) g.setAttribute(attr, use.getAttribute(attr))
        if (symbol.getAttribute("viewBox") && !copy.getAttribute("viewBox")) copy.setAttribute("viewBox", symbol.getAttribute("viewBox"))
        use.replaceWith(g)
      }
      // currentColor and inherited fills need a colour once the drawing leaves the page.
      const cs = getComputedStyle(svg)
      if (!copy.getAttribute("fill") && cs.fill && cs.fill !== "rgb(0, 0, 0)") copy.setAttribute("fill", cs.fill)
      if (!copy.getAttribute("color")) copy.setAttribute("color", cs.color)
      if (!copy.getAttribute("width")) copy.setAttribute("width", String(rect[2]))
      if (!copy.getAttribute("height")) copy.setAttribute("height", String(rect[3]))
      copy.setAttribute("xmlns", "http://www.w3.org/2000/svg")
      if (copy.outerHTML.includes("xlink:")) copy.setAttribute("xmlns:xlink", "http://www.w3.org/1999/xlink")
      markup = copy.outerHTML
    } catch {
      markup = null
    }
    if (!markup || markup.length > maxSvgBytes || svgBytes + markup.length > maxSvgBytes * 8) continue
    svgBytes += markup.length
    push(svg, { kind: "svg", markup, alt: svg.getAttribute("aria-label") || (svg.querySelector("title") ? svg.querySelector("title").textContent.trim().slice(0, 300) : null) || null })
  }

  // CSS images, quoted data: URLs included, and boxes painted by CSS alone that read as icons.
  const URL_RE = /url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)"']*))\s*\)/g
  const PROPS = ["backgroundImage", "maskImage", "webkitMaskImage", "listStyleImage", "borderImageSource", "content"]
  const ICON_FONT = /awesome|material (icons|symbols)|material-(icons|symbols)|glyphicons|icomoon|ionicons|feather|remixicon|bootstrap-icons|boxicons|tabler|phosphor|lucide|iconfont|icon-font|dashicons/i
  const painted = (cs) => cs.backgroundColor !== "rgba(0, 0, 0, 0)" || parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderRightWidth) > 0 || cs.backgroundImage.includes("gradient")
  const elements = all("*")
  let scanned = 0
  for (const el of elements) {
    if (++scanned > maxElements) break
    if (el.namespaceURI === "http://www.w3.org/2000/svg") continue
    for (const pseudo of [null, "::before", "::after"]) {
      const cs = getComputedStyle(el, pseudo)
      if (pseudo && (cs.content === "none" || cs.content === "normal")) continue
      for (const prop of PROPS) {
        const value = cs[prop]
        if (!value || !value.includes("url(")) continue
        const urls = [...value.matchAll(URL_RE)].map((m) => (m[1] ?? m[2] ?? m[3] ?? "").replace(/\\(.)/g, "$1").trim()).filter(Boolean)
        for (const u of urls) {
          const url = u.startsWith("data:") ? u : abs(u)
          if (!url) continue
          push(el, { kind: "css", url, prop, mask: /mask/i.test(prop), pseudo: !!pseudo, alt: pseudo ? null : undefined })
        }
      }
      // An icon-font glyph or a small painted shape inside a control: no file behind it, so Node crops it from the screenshot.
      const host = closest(el, "a, button, summary, label, [role=button], [role=menuitem], [role=tab]")
      if (!host || el.querySelector("img, svg, video, canvas")) continue
      if (pseudo) {
        const glyph = /^["'][\uE000-\uF8FF\u{F0000}-\u{FFFFD}]["']$/u.test(cs.content)
        const blank = cs.content === '""' || cs.content === "''"
        if (!glyph && !(blank && painted(cs))) continue
        const r = el.getBoundingClientRect()
        // The pseudo-element's own box isn't exposed: its font size bounds a glyph, its width and height a painted shape.
        const w = glyph ? parseFloat(cs.fontSize) : parseFloat(cs.width)
        const h = glyph ? parseFloat(cs.fontSize) : parseFloat(cs.height)
        if (!(w >= 8 && w <= 40 && h >= 8 && h <= 40)) continue
        const before = pseudo === "::before"
        const x = before ? r.left : r.right - w
        const y = r.top + (r.height - h) / 2
        const rect = [Math.round(x + scrollX), Math.round(y + scrollY), Math.round(w), Math.round(h)]
        items.push({ kind: "drawn", glyph, rect, visible: shown(el, box(el)), section: sectionAt(rect), alt: label(host), ...context(el) })
      } else if (ICON_FONT.test(cs.fontFamily) && !el.children.length && el.textContent.trim().length > 0 && el.textContent.trim().length < 40) {
        const rect = box(el)
        if (rect[2] < 8 || rect[2] > 48 || rect[3] < 8 || rect[3] > 48) continue
        items.push({ kind: "drawn", glyph: true, rect, visible: shown(el, rect), section: sectionAt(rect), alt: label(host) || el.textContent.trim().slice(0, 60), ...context(el) })
      }
    }
  }
  const links = [...document.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"], link[rel="mask-icon"], meta[property="og:image"], meta[name="twitter:image"]')]
    .map((m) => ({ kind: "meta", url: abs(m.getAttribute("href") || m.getAttribute("content") || ""), rel: (m.getAttribute("rel") || m.getAttribute("property") || m.getAttribute("name") || "").toLowerCase() }))
    .filter((m) => m.url)
  return { items, links, viewport: [innerWidth, innerHeight], scanned, shadowRoots: roots.length - 1 }
}
