import { test } from "node:test"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import {
  ALL_SITE_PATHS,
  ALTERNATIVES_HUB_PATH,
  COMPARE_PATHS,
  DOC_PATHS,
  MCP_TOOL_COUNT,
  MCP_TOOL_NAMES,
  SITE_URL,
  faqs,
  galleryComparison,
  isAlternativesHubPath,
  isComparePath,
  isSitePath,
  siteSeo,
  type SitePath,
} from "../src/site/seo-copy"
import { ALTERNATIVES_HUB, COMPARE_DATA, COMPARE_SLUGS, isCompareSlug } from "../src/components/site/compare/compare-data"
import { buildStructuredData, serializeJsonLd } from "../src/site/structured-data"
import { generateArtifacts } from "../scripts/generate-llms.mjs"
import { cn } from "../src/lib/utils"

const execFileAsync = promisify(execFile)
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const paths = Object.keys(siteSeo) as SitePath[]

function wordsIn(value: unknown): number {
  if (typeof value === "string") return value.match(/[A-Za-z0-9][A-Za-z0-9'’-]*/g)?.length ?? 0
  if (Array.isArray(value)) return value.reduce((sum, item) => sum + wordsIn(item), 0)
  if (!value || typeof value !== "object") return 0
  return Object.entries(value as Record<string, unknown>).reduce((sum, [key, item]) => sum + (key === "path" || key === "toolUrl" || key === "slug" ? 0 : wordsIn(item)), 0)
}

test("the eleven canonical routes have unique, search-shaped titles and descriptions", () => {
  assert.equal(ALL_SITE_PATHS.length, 11)
  assert.equal(paths.length, 11)
  assert.deepEqual(ALL_SITE_PATHS, ["/", ...DOC_PATHS, ALTERNATIVES_HUB_PATH, ...COMPARE_PATHS])
  assert.deepEqual(paths, [...ALL_SITE_PATHS])
  assert.equal(new Set(paths).size, paths.length)
  assert.equal(new Set(paths.map((path) => siteSeo[path].title)).size, paths.length)
  assert.equal(new Set(paths.map((path) => siteSeo[path].description)).size, paths.length)
  for (const path of paths) {
    const page = siteSeo[path]
    assert.equal(page.path, path)
    assert.ok(page.title.length <= 60, `${path} title is ${page.title.length} characters`)
    assert.ok(page.description.length >= 140 && page.description.length <= 160, `${path} description is ${page.description.length} characters`)
    assert.ok(page.summary.length > 20, `${path} summary is too short`)
    assert.ok(!page.title.includes("·"), `${path} title should not include the old site suffix`)
  }
  assert.equal(isSitePath("/docs/connect"), true)
  assert.equal(isSitePath("/alternatives"), true)
  assert.equal(isSitePath("/alternatives/mobbin"), true)
  assert.equal(isSitePath("/docs"), false)
  assert.equal(isSitePath("/guide"), false)
  assert.equal(isAlternativesHubPath("/alternatives"), true)
  assert.equal(isAlternativesHubPath("/alternatives/mobbin"), false)
  assert.equal(isComparePath("/alternatives"), false)
  assert.equal(isComparePath("/alternatives/cosmos"), true)
  assert.equal(isComparePath("/docs/connect"), false)
  assert.equal(isCompareSlug(undefined), false)
  assert.equal(isCompareSlug("mobbin"), true)
  assert.equal(isCompareSlug("design-gallery"), false)
})

test("the canonical FAQ covers the questions agents and people ask, without duplicates", () => {
  assert.ok(faqs.length >= 15)
  assert.equal(new Set(faqs.map((item) => item.question)).size, faqs.length)
  for (const item of faqs) {
    assert.ok(item.question.endsWith("?"), item.question)
    assert.ok(item.answer.length >= 80, item.question)
  }
  const text = faqs.map((item) => `${item.question} ${item.answer}`).join("\n")
  for (const phrase of [
    "Mobbin",
    "Cosmos",
    "Claude Code",
    "Cursor",
    "Codex",
    "OpenCode",
    "Windows",
    "17",
    "Cloudflare",
    "Apache License 2.0",
    "Commons Clause",
    "agentic design gallery",
    "source-available",
  ]) {
    assert.match(text, new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), phrase)
  }
  assert.equal(MCP_TOOL_COUNT, 17)
  assert.equal(MCP_TOOL_NAMES.length, 17)
  assert.ok(galleryComparison.rows.length >= 4)
  for (const name of ["Mobbin", "Cosmos", "Refero", "Design Gallery", "Godly", "Savee", "Are.na", "Eagle"]) {
    assert.match(galleryComparison.intro, new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), name)
  }
})

test("the alternatives hub and each comparison page have enough prose, structured tables and synced FAQs", () => {
  assert.equal(ALTERNATIVES_HUB.path, "/alternatives")
  assert.ok(wordsIn(ALTERNATIVES_HUB) >= 400, `alternatives hub has ${wordsIn(ALTERNATIVES_HUB)} words`)
  assert.ok(ALTERNATIVES_HUB.matrixRows.length >= 6, "alternatives hub matrix is too small")
  assert.ok(ALTERNATIVES_HUB.matrixRows.every((row) => row.label && row.snip && row.mobbin && row.cosmos && row.refero))
  assert.ok(ALTERNATIVES_HUB.faqs.length >= 4)
  assert.equal(new Set(ALTERNATIVES_HUB.faqs.map((item) => item.question)).size, ALTERNATIVES_HUB.faqs.length)
  assert.ok(ALTERNATIVES_HUB.faqs.every((item) => item.question.endsWith("?") && item.answer.length >= 80))

  assert.deepEqual(COMPARE_SLUGS, ["mobbin", "cosmos", "refero"])
  for (const slug of COMPARE_SLUGS) {
    const data = COMPARE_DATA[slug]
    assert.equal(data.slug, slug)
    assert.equal(data.path, `/alternatives/${slug}`)
    assert.ok(wordsIn(data) >= 650, `${slug} has ${wordsIn(data)} words`)
    assert.ok(data.rows.length >= 8, `${slug} comparison table is too small`)
    assert.ok(data.rows.every((row) => row.label && row.tool && row.snip), slug)
    assert.ok(data.faqs.length >= 5, `${slug} needs a useful FAQ`)
    assert.equal(new Set(data.faqs.map((item) => item.question)).size, data.faqs.length)
    assert.ok(data.faqs.every((item) => item.question.endsWith("?") && item.answer.length >= 80), slug)
    assert.ok(data.pickTool.length >= 3 && data.pickSnip.length >= 3 && data.together.length >= 2, slug)
    assert.equal(data.shortVersion.tool.length > 20, true)
    assert.equal(data.shortVersion.snip.length > 20, true)
  }
  assert.equal(new Set(COMPARE_SLUGS.map((slug) => COMPARE_DATA[slug].tool)).size, 3)
  assert.equal(new Set(COMPARE_SLUGS.map((slug) => COMPARE_DATA[slug].title)).size, 3)
})

test("comparison and hub components keep the zero-motion, single-h1 and open-first-FAQ contract", async () => {
  for (const file of [
    "web/src/components/site/compare/compare-page.tsx",
    "web/src/components/site/compare/alternatives-hub-page.tsx",
  ]) {
    const source = await readFile(path.join(repoRoot, file), "utf8")
    assert.equal((source.match(/<h1\b/g) ?? []).length, 1, file)
    assert.equal(/from "motion\/react"|SiteFonts|import \{[^}]*\b(spring|soft|stagger|rise)\b/.test(source), false, file)
    assert.match(source, /<details[^>]*open=\{i === 0\}/, file)
    assert.match(source, /href="\/docs\/install"/, file)
    assert.match(source, /href="\/llms\.txt"/, file)
    assert.equal(/style="[^"]*opacity/.test(source), false, file)
  }
})

test("docs chrome omits GitHub edit links and landing headings keep leading-none after cn()", async () => {
  const docsSource = await readFile(path.join(repoRoot, "web/src/components/docs/docs-page.tsx"), "utf8")
  assert.equal(docsSource.includes("Edit this page on GitHub"), false)

  const landingSource = await readFile(path.join(repoRoot, "web/src/components/landing-page.tsx"), "utf8")
  assert.equal(landingSource.includes('id="compare"'), false)
  assert.equal(landingSource.includes("galleryComparison"), false)
  const h2Matches = [...landingSource.matchAll(/<h2\s+className=\{cn\(([\s\S]*?)\)\}>/g)].filter((m) => m[1].includes("leading-none"))
  assert.equal(h2Matches.length, 4)
  for (const match of h2Matches) {
    const tokens = [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1])
    const merged = cn(...tokens)
    assert.ok(merged.split(/\s+/).includes("leading-none"), `cn() dropped leading-none: ${merged}`)
  }
})

test("the privacy page separates app telemetry from public-site page metrics and images have layout attributes", async () => {
  const source = await readFile(path.join(repoRoot, "web/src/components/docs/content/privacy.tsx"), "utf8")
  assert.match(source, /zero analytics/)
  assert.match(source, /Snip\.app sends zero analytics in local mode/)
  assert.match(source, /usesnip\.dev uses cookieless Cloudflare Web Analytics/)
  const images = [...source.matchAll(/<img\b[^>]*>/g)].map((match) => match[0])
  assert.ok(images.length >= 1)
  for (const image of images) {
    for (const attribute of ["alt=", "width=", "height=", 'loading="lazy"', 'decoding="async"']) assert.ok(image.includes(attribute), `${image} is missing ${attribute}`)
  }
})

test("JSON-LD has the right graph for home, docs, /alternatives hub and comparison pages", () => {
  const home = buildStructuredData("/")
  assert.equal(home["@context"], "https://schema.org")
  const homeTypes = (home["@graph"] as Record<string, unknown>[]).map((node) => node["@type"])
  assert.deepEqual(homeTypes, ["Organization", "WebSite", "SoftwareApplication", "FAQPage"])

  const software = (home["@graph"] as Record<string, unknown>[]).find((node) => node["@type"] === "SoftwareApplication")!
  assert.equal(software.applicationCategory, "DeveloperApplication")
  assert.equal(software.operatingSystem, "macOS")
  assert.equal((software.offers as Record<string, unknown>).price, "0")
  assert.equal(software.codeRepository, "https://github.com/MaxChen04/Snip")
  assert.equal(software.screenshot, "https://usesnip.dev/og.jpg")
  assert.equal((home["@graph"] as Record<string, unknown>[]).find((node) => node["@type"] === "FAQPage")!.mainEntity instanceof Array, true)
  assert.equal((home["@graph"] as Record<string, unknown>[]).find((node) => node["@type"] === "Organization")!.logo instanceof Object, true)
  assert.equal(((home["@graph"] as Record<string, unknown>[]).find((node) => node["@type"] === "Organization")!.logo as Record<string, unknown>).url, "https://usesnip.dev/site/icons/logo-512.png")

  const hubGraph = buildStructuredData("/alternatives")
  const hubNodes = hubGraph["@graph"] as Record<string, unknown>[]
  assert.deepEqual(
    hubNodes.map((node) => node["@type"]),
    ["Organization", "WebSite", "CollectionPage", "ItemList", "BreadcrumbList", "FAQPage"],
  )
  const hubCollection = hubNodes.find((node) => node["@type"] === "CollectionPage")!
  assert.equal(hubCollection.url, `${SITE_URL}/alternatives`)
  assert.equal(hubCollection.name, siteSeo["/alternatives"].title)
  const hubList = hubNodes.find((node) => node["@type"] === "ItemList")!
  assert.equal((hubList.itemListElement as unknown[]).length, 3)
  const hubCrumbs = hubNodes.find((node) => node["@type"] === "BreadcrumbList")!
  assert.equal((hubCrumbs.itemListElement as unknown[]).length, 2)
  const hubFaq = hubNodes.find((node) => node["@type"] === "FAQPage")!
  assert.deepEqual(
    (hubFaq.mainEntity as Record<string, unknown>[]).map((item) => item.name),
    ALTERNATIVES_HUB.faqs.map((item) => item.question),
  )

  for (const path of paths.filter((path): path is Exclude<SitePath, "/"> => path !== "/" && !isAlternativesHubPath(path) && !isComparePath(path))) {
    const graph = buildStructuredData(path)
    const types = (graph["@graph"] as Record<string, unknown>[]).map((node) => node["@type"])
    assert.deepEqual(types, ["Organization", "WebSite", "TechArticle", "BreadcrumbList"], path)
    const article = (graph["@graph"] as Record<string, unknown>[]).find((node) => node["@type"] === "TechArticle")!
    assert.equal(article.url, `${SITE_URL}${path}`)
    assert.equal(article.headline, siteSeo[path].title)
    assert.equal("dateModified" in article, false, `${path} must not invent a dateModified`)
    const breadcrumbs = (graph["@graph"] as Record<string, unknown>[]).find((node) => node["@type"] === "BreadcrumbList")!
    assert.equal((breadcrumbs.itemListElement as unknown[]).length, 3)
    assert.equal((breadcrumbs.itemListElement as Record<string, unknown>[])[1].name, "Docs")
  }

  for (const slug of COMPARE_SLUGS) {
    const data = COMPARE_DATA[slug]
    const graph = buildStructuredData(data.path)
    const nodes = graph["@graph"] as Record<string, unknown>[]
    assert.deepEqual(nodes.map((node) => node["@type"]), ["Organization", "WebSite", "TechArticle", "BreadcrumbList", "FAQPage"], data.path)
    const article = nodes.find((node) => node["@type"] === "TechArticle")!
    assert.equal(article.url, `${SITE_URL}${data.path}`)
    assert.equal(article.headline, siteSeo[data.path].title)
    const breadcrumbs = nodes.find((node) => node["@type"] === "BreadcrumbList")!
    const items = breadcrumbs.itemListElement as Record<string, unknown>[]
    assert.equal(items[1].name, "Alternatives")
    assert.equal(items[1].item, `${SITE_URL}/alternatives`)
    const faq = nodes.find((node) => node["@type"] === "FAQPage")!
    const questions = (faq.mainEntity as Record<string, unknown>[]).map((item) => item.name)
    assert.deepEqual(questions, data.faqs.map((item) => item.question))
  }

  const dated = buildStructuredData("/docs/install", { dateModified: "2026-11-29" })
  const article = (dated["@graph"] as Record<string, unknown>[]).find((node) => node["@type"] === "TechArticle")!
  assert.equal(article.dateModified, "2026-11-29")
  assert.throws(() => buildStructuredData("/guide" as SitePath), /Unknown public route/)
})

test("JSON-LD serialization escapes the characters that could end a script element", () => {
  const original = { value: "<script>alert('&')</script>" }
  const serialized = serializeJsonLd(original)
  assert.equal(serialized, '{"value":"\\u003cscript\\u003ealert(\'\\u0026\')\\u003c/script\\u003e"}')
  assert.deepEqual(JSON.parse(serialized), original)
  assert.equal(serialized.includes("<"), false)
  assert.equal(serialized.includes(">"), false)
  assert.equal(serialized.includes("&"), false)

  const graph = buildStructuredData("/")
  const graphText = serializeJsonLd(graph)
  assert.deepEqual(JSON.parse(graphText), graph)
  assert.equal(graphText.includes("<"), false)
  assert.equal(graphText.includes(">"), false)
  assert.equal(graphText.includes("&"), false)
})

test("the generated llms files name every documented tool and repeat the canonical facts", async () => {
  const { artifacts, pages, compare, toolRows } = await generateArtifacts()
  assert.equal(pages.length, 6)
  assert.equal(compare.COMPARE_SLUGS.length, 3)
  assert.equal(toolRows.length, 17)
  assert.deepEqual(toolRows.map((tool) => tool.name), [...MCP_TOOL_NAMES])
  assert.equal(toolRows.some((tool) => tool.name === "get_cloud_setup_status"), false)
  assert.equal(artifacts.size, 12)

  const llms = artifacts.get("llms.txt")!
  assert.ok(llms)
  assert.ok(llms.includes("## Alternatives"))
  assert.ok(llms.includes("https://usesnip.dev/alternatives.md"))
  for (const slug of COMPARE_SLUGS) assert.ok(llms.includes(`https://usesnip.dev/alternatives/${slug}.md`), slug)
  for (const name of MCP_TOOL_NAMES) assert.ok(llms.includes(`\`${name}\``), name)
  for (const phrase of [
    "MCP tools: 17",
    "3,000 to 6,000",
    "Node.js 22.18+ or 24.11+",
    "40 seconds by default (up to 50)",
    "Apache License 2.0 with the Commons Clause",
    "agentic design gallery",
    "design gallery MCP",
    "Version: 0.2.0",
    "Claude Code",
    "Cursor",
    "Codex",
    "OpenCode",
    "cookieless Cloudflare Web Analytics",
  ]) {
    assert.ok(llms.includes(phrase), phrase)
  }
  for (const contradiction of ["14 tools", "1,500", "50 seconds or less", "waits up to 40 seconds", "get_cloud_setup_status"]) {
    assert.equal(llms.includes(contradiction), false, contradiction)
  }

  const full = artifacts.get("llms-full.txt")!
  for (const page of pages) assert.ok(full.includes(`## ${page.title}`), page.title)
  for (const item of faqs) assert.ok(full.includes(`### ${item.question}`), item.question)
  assert.ok(full.includes(`## ${ALTERNATIVES_HUB.title}`))
  for (const item of ALTERNATIVES_HUB.faqs) assert.ok(full.includes(`#### ${item.question}`), item.question)
  for (const slug of COMPARE_SLUGS) {
    const data = COMPARE_DATA[slug]
    assert.ok(full.includes(`## Snip vs ${data.tool}`), slug)
    for (const item of data.faqs) assert.ok(full.includes(`#### ${item.question}`), item.question)
    assert.ok(full.includes(`- \`search_references\`: Ranks your websites`), "tool format")
  }
  assert.ok(full.includes("## MCP tools"))
  assert.ok(full.includes("- `search_references`: Ranks your websites by notes, titles, section labels and captured text."))
  assert.ok(full.includes("\n# Claude Code\n$ claude plugin marketplace add"), "code comments keep their heading level")
  assert.ok(full.includes("\n# ~/.config/opencode/opencode.json\n"), "file-path comments keep their heading level")

  const hubMd = artifacts.get("alternatives.md")!
  assert.ok(hubMd.startsWith(`# ${ALTERNATIVES_HUB.title}\n\n`))
  assert.ok(hubMd.includes(`Canonical: ${SITE_URL}/alternatives`))
  assert.ok(hubMd.includes("## Comparison matrix"))

  for (const page of pages) {
    const markdown = artifacts.get(`docs/${page.slug}.md`)!
    assert.ok(markdown.startsWith(`# ${page.title}\n\n`), page.slug)
    assert.ok(markdown.includes(`Canonical: ${SITE_URL}/docs/${page.slug}`), page.slug)
  }
  for (const slug of COMPARE_SLUGS) {
    const data = COMPARE_DATA[slug]
    const markdown = artifacts.get(`alternatives/${slug}.md`)!
    assert.ok(markdown.startsWith(`# ${data.title}\n\n`), slug)
    assert.ok(markdown.includes(`Canonical: ${SITE_URL}${data.path}`), slug)
    assert.ok(markdown.includes(`## ${data.tool} vs Snip`), slug)
  }
  const install = artifacts.get("docs/install.md")!
  for (const tab of ["Claude Code", "Codex", "OpenCode", "Snip plugin"]) assert.ok(install.includes(tab), tab)
  const all = [...artifacts.values()].join("\n")
  assert.equal(/https:\/\/snip\.[a-z0-9-]+\.workers\.dev/i.test(all), false, "generated docs must not carry a real cloud host")
})

test("the generator's --check mode accepts fresh output and rejects stale output", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "snip-llms-"))
  try {
    const first = await execFileAsync(process.execPath, ["web/scripts/generate-llms.mjs", "--outDir", dir], { cwd: repoRoot })
    assert.match(first.stdout, /Generated 12 files/)
    const check = await execFileAsync(process.execPath, ["web/scripts/generate-llms.mjs", "--outDir", dir, "--check"], { cwd: repoRoot })
    assert.match(check.stdout, /llms output is current/)
    await appendFile(path.join(dir, "llms.txt"), "\nstale\n")
    await assert.rejects(execFileAsync(process.execPath, ["web/scripts/generate-llms.mjs", "--outDir", dir, "--check"], { cwd: repoRoot }), /llms output is stale/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
