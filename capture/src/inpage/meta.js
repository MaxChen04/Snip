// Evaluated in the captured page: title, description, favicon, canonical URL, same-site links, and for search and the
// site's label the names the site declares (og:site_name, the JSON-LD organization) and its visible h1-h3 headings.
() => {
  const abs = (h) => {
    try {
      return new URL(h, location.href).href
    } catch {
      return null
    }
  }
  const icon =
    document.querySelector('link[rel~="icon"][sizes="32x32"], link[rel~="icon"][type="image/png"], link[rel~="icon"], link[rel="apple-touch-icon"]')
  const links = [...document.querySelectorAll("a[href]")]
    .map((a) => ({ href: abs(a.getAttribute("href")), nav: !!a.closest("nav, header, footer") }))
    .filter((l) => l.href)
  const canonical = document.querySelector('link[rel~="canonical"]')?.getAttribute("href")
  const siteName = document.querySelector('meta[property="og:site_name"]')?.getAttribute("content")?.trim() || document.querySelector('meta[name="application-name"]')?.getAttribute("content")?.trim() || null
  // The first JSON-LD Organization, WebSite or business with a name, at the top level or in an @graph.
  let orgName = null
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const json = JSON.parse(s.textContent || "")
      for (const o of Array.isArray(json) ? json : json && Array.isArray(json["@graph"]) ? json["@graph"] : [json]) {
        const types = o && [].concat(o["@type"] || [])
        if (types && types.some((t) => ["Organization", "WebSite", "Corporation", "LocalBusiness"].includes(t)) && typeof o.name === "string" && o.name.trim()) {
          // JSON-LD text often carries HTML entities ("Acme &amp; Co"): decode them as text, never as markup.
          const decoder = document.createElement("textarea")
          decoder.innerHTML = o.name
          orgName = decoder.value.replace(/\s+/g, " ").trim().slice(0, 200)
          break
        }
      }
    } catch {}
    if (orgName) break
  }
  const headings = []
  for (const h of document.querySelectorAll("h1, h2, h3")) {
    if (h.checkVisibility && !h.checkVisibility()) continue
    const t = (h.textContent || "").replace(/\s+/g, " ").trim().slice(0, 200)
    if (t && !headings.includes(t)) headings.push(t)
    if (headings.length === 40) break
  }
  return {
    canonical: canonical ? abs(canonical) : null,
    title: document.title || null,
    description: document.querySelector('meta[name="description"], meta[property="og:description"]')?.getAttribute("content") || null,
    favicon: icon ? abs(icon.getAttribute("href")) : abs("/favicon.ico"),
    links,
    siteName: siteName ? siteName.slice(0, 200) : null,
    orgName,
    headings,
  }
}
