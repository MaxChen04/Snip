import {
  ALL_SITE_PATHS,
  ALTERNATIVES_HUB_PATH,
  MCP_TOOL_COUNT,
  REPO_URL,
  SITE_NAME,
  SITE_URL,
  SOFTWARE_VERSION,
  faqs,
  isAlternativesHubPath,
  isComparePath,
  siteSeo,
  type FaqItem,
  type SitePath,
} from "./seo-copy"
import { ALTERNATIVES_HUB, COMPARE_DATA, COMPARE_SLUGS, type CompareSlug } from "../components/site/compare/compare-data"

/**
 * JSON-LD for the public site.
 *
 * Every page carries the Organization and WebSite nodes. The home page adds SoftwareApplication and FAQPage;
 * the /alternatives hub adds CollectionPage, ItemList, BreadcrumbList and FAQPage; each docs or comparison page
 * adds TechArticle and BreadcrumbList, and comparison pages add their own FAQPage. Serialize with
 * `serializeJsonLd` so a string can never close the surrounding <script> element.
 */

type JsonLd = Record<string, unknown>

const ORGANIZATION_ID = `${SITE_URL}/#organization`
const WEBSITE_ID = `${SITE_URL}/#website`
const SOFTWARE_ID = `${SITE_URL}/#software`
const absolute = (path: string) => `${SITE_URL}${path}`

const organization = (): JsonLd => ({
  "@type": "Organization",
  "@id": ORGANIZATION_ID,
  name: SITE_NAME,
  url: SITE_URL,
  logo: {
    "@type": "ImageObject",
    url: `${SITE_URL}/site/icons/logo-512.png`,
    width: 512,
    height: 512,
  },
  sameAs: [REPO_URL],
})

const website = (): JsonLd => ({
  "@type": "WebSite",
  "@id": WEBSITE_ID,
  name: SITE_NAME,
  alternateName: ["Snip Agentic Design Gallery", "Snip Design Gallery MCP"],
  url: SITE_URL,
  description: siteSeo["/"].description,
  inLanguage: "en",
  publisher: { "@id": ORGANIZATION_ID },
})

const softwareApplication = (): JsonLd => ({
  "@type": "SoftwareApplication",
  "@id": SOFTWARE_ID,
  name: SITE_NAME,
  alternateName: ["Snip MCP", "Snip Design Gallery MCP", "Snip Agentic Design Gallery"],
  applicationCategory: "DeveloperApplication",
  applicationSubCategory: "Agentic design gallery and website reference library",
  operatingSystem: "macOS",
  softwareRequirements: "macOS 14 or later on Apple Silicon. The capture agent needs Node.js 22.18+ or 24.11+ on macOS or Linux.",
  softwareVersion: SOFTWARE_VERSION,
  description: siteSeo["/"].description,
  url: SITE_URL,
  downloadUrl: `${REPO_URL}/releases`,
  codeRepository: REPO_URL,
  license: `${REPO_URL}/blob/main/LICENSE`,
  offers: {
    "@type": "Offer",
    price: "0",
    priceCurrency: "USD",
  },
  featureList: [
    "Capture a whole site or one page into a private, local-first agentic design gallery on your Mac",
    `Search pages, computed styles, design tokens and motion over a local design gallery MCP server with ${MCP_TOOL_COUNT} tools`,
    "Export any captured site as a .zip",
    "Run an optional cloud library in your own Cloudflare account",
  ],
  screenshot: `${SITE_URL}/og.jpg`,
  sameAs: [REPO_URL],
  publisher: { "@id": ORGANIZATION_ID },
  isPartOf: { "@id": WEBSITE_ID },
})

const faqPage = (id: string, items: FaqItem[]): JsonLd => ({
  "@type": "FAQPage",
  "@id": id,
  mainEntity: items.map((item) => ({
    "@type": "Question",
    name: item.question,
    acceptedAnswer: {
      "@type": "Answer",
      text: item.answer,
    },
  })),
  isPartOf: { "@id": WEBSITE_ID },
})

const techArticle = (path: Exclude<SitePath, "/" | typeof ALTERNATIVES_HUB_PATH>, dateModified?: string): JsonLd => {
  const page = siteSeo[path]
  return {
    "@type": "TechArticle",
    "@id": `${absolute(path)}#article`,
    headline: page.title,
    description: page.description,
    url: absolute(path),
    mainEntityOfPage: { "@id": absolute(path) },
    inLanguage: "en",
    about: { "@id": SOFTWARE_ID },
    isPartOf: { "@id": WEBSITE_ID },
    author: { "@id": ORGANIZATION_ID },
    publisher: { "@id": ORGANIZATION_ID },
    ...(dateModified ? { dateModified } : {}),
  }
}

const alternativesCollection = (dateModified?: string): JsonLd[] => {
  const page = siteSeo[ALTERNATIVES_HUB_PATH]
  const listId = `${absolute(ALTERNATIVES_HUB_PATH)}#list`
  return [
    {
      "@type": "CollectionPage",
      "@id": `${absolute(ALTERNATIVES_HUB_PATH)}#page`,
      name: page.title,
      description: page.description,
      url: absolute(ALTERNATIVES_HUB_PATH),
      inLanguage: "en",
      about: { "@id": SOFTWARE_ID },
      isPartOf: { "@id": WEBSITE_ID },
      mainEntity: { "@id": listId },
      ...(dateModified ? { dateModified } : {}),
    },
    {
      "@type": "ItemList",
      "@id": listId,
      name: "Snip design gallery alternatives comparisons",
      itemListElement: COMPARE_SLUGS.map((slug, index) => {
        const item = COMPARE_DATA[slug]
        return {
          "@type": "ListItem",
          position: index + 1,
          name: siteSeo[item.path].title,
          url: absolute(item.path),
        }
      }),
    },
  ]
}

const breadcrumbList = (path: Exclude<SitePath, "/">): JsonLd => {
  if (isAlternativesHubPath(path)) {
    return {
      "@type": "BreadcrumbList",
      "@id": `${absolute(path)}#breadcrumb`,
      itemListElement: [
        {
          "@type": "ListItem",
          position: 1,
          name: "Home",
          item: `${SITE_URL}/`,
        },
        {
          "@type": "ListItem",
          position: 2,
          name: "Alternatives",
          item: absolute(path),
        },
      ],
    }
  }
  const section = isComparePath(path)
    ? { name: "Alternatives", item: `${SITE_URL}/alternatives` }
    : { name: "Docs", item: `${SITE_URL}/docs` }
  return {
    "@type": "BreadcrumbList",
    "@id": `${absolute(path)}#breadcrumb`,
    itemListElement: [
      {
        "@type": "ListItem",
        position: 1,
        name: "Home",
        item: `${SITE_URL}/`,
      },
      {
        "@type": "ListItem",
        position: 2,
        name: section.name,
        item: section.item,
      },
      {
        "@type": "ListItem",
        position: 3,
        name: siteSeo[path].title,
        item: absolute(path),
      },
    ],
  }
}

export type StructuredDataOptions = {
  /** An ISO 8601 date from the repository, not the build date. Omit it when no real date is available. */
  dateModified?: string
}

/** Build the complete @graph for a canonical public route. */
export function buildStructuredData(path: SitePath, options: StructuredDataOptions = {}): JsonLd {
  if (!(ALL_SITE_PATHS as readonly string[]).includes(path)) throw new Error(`Unknown public route: ${path}`)
  const graph: JsonLd[] = [organization(), website()]
  if (path === "/") {
    graph.push(softwareApplication(), faqPage(`${SITE_URL}/#faq`, faqs))
  } else if (isAlternativesHubPath(path)) {
    graph.push(...alternativesCollection(options.dateModified), breadcrumbList(path), faqPage(`${absolute(path)}#faq`, ALTERNATIVES_HUB.faqs))
  } else {
    graph.push(techArticle(path, options.dateModified), breadcrumbList(path))
    if (isComparePath(path)) {
      const slug = path.replace("/alternatives/", "") as CompareSlug
      graph.push(faqPage(`${absolute(path)}#faq`, COMPARE_DATA[slug].faqs))
    }
  }
  return {
    "@context": "https://schema.org",
    "@graph": graph,
  }
}

/**
 * JSON.stringify, then escape the three characters that can end a <script> element or start an HTML entity.
 * JSON.parse still returns the original characters because each escape is a valid JSON unicode escape.
 */
export function serializeJsonLd(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026")
}
