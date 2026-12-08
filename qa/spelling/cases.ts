import * as db from "../../web/worker/db"

// The spelling evaluation: does search correct a misspelled word, and leave a real word alone?
// The library below is written so that every real word in REAL is missing from it while a word one or two edits away
// is there (black/back, warm/worm), which is what a small real library looks like to the corrector. TYPOS are
// misspellings of words the library does have, NAME_TYPOS of its sites' names. A misspelling counts as handled only
// when search says what it read it as, so the user can see the correction and search as typed instead.
// run.ts prints the score; web/tests/search-spelling.test.ts asserts it.

interface Site { url: string; title: string; pages: { path: string; title: string; headings: string[]; body: string }[] }

export const LIBRARY: Site[] = [
  {
    url: "https://ledger.test", title: "Ledger — Analytics for finance teams",
    pages: [
      { path: "/", title: "Ledger analytics dashboard", headings: ["Get back hours every week", "Integrations your team already uses"],
        body: "A dashboard your whole team can read. Save time with templates, sort by account, and look back at every quarter. Clear charts, a nav that stays out of the way and a header you can pin. Call us or book a demo." },
      { path: "/pricing", title: "Pricing — Ledger", headings: ["Simple pricing", "Compare features"],
        body: "Pricing that grows with your team. The minimum plan covers ten seats. Every element of the plan is listed: support, onboarding, analytics, single sign-on and the search across reports. Cancel any time." },
      { path: "/careers", title: "Careers at Ledger", headings: ["Open roles", "Our team"],
        body: "Join a team that cares about craft. Every role here owns real work. We meet in person twice a year and the rest of the time we sleep well, ship well and grow together." },
    ],
  },
  {
    url: "https://orchard.test", title: "Orchard — garden supplies",
    pages: [
      { path: "/", title: "Orchard garden supplies", headings: ["Grow more with less", "From seed to river bank"],
        body: "Compost, worm farms and grass seed for every plan. Our tools have a good grip and a steel edge that stays sharp season after season. Free delivery over fifty dollars. Load your cart, then check out." },
      { path: "/checkout", title: "Checkout — Orchard", headings: ["Your cart", "Delivery"],
        body: "Review your cart and pay. Copy your order number for tracking. Our team is here to help seven days a week." },
      { path: "/blog/lamb-stew", title: "Spring lamb with garden greens", headings: ["Recipe", "What to cook next"],
        body: "A slow lamb stew with green herbs from the garden. Cut the onions, cook them low and let it float on the broth. We grow the herbs in a bent wire frame by the planet sculpture on our river walk. Funny how good it tastes." },
    ],
  },
  {
    url: "https://kiln.test", title: "Kiln — design studio",
    pages: [
      { path: "/", title: "Kiln studio portfolio", headings: ["Selected work", "Testimonials", "Brand and typography"],
        body: "Kiln is a studio for brand, typography and illustration. Our portfolio spans identity work, websites and print. The canvas is where we start: a spine of ideas, a team that grows them and an edge in every frame. Testimonials from clients follow." },
      { path: "/work/meridian", title: "Meridian — case study", headings: ["The challenge", "Color and palette", "Gradient system"],
        body: "A new color palette, a gradient system and a role for every element. A sliver of purple and a bolt of green carry the brand across the website, the footer and the navigation. We kept a minimum of type sizes." },
      { path: "/contact", title: "Contact Kiln", headings: ["Say hello"],
        body: "Tell us about your project. The bus stops right here, at the vantage point by the old mill. Punch in the code at the door and come in." },
    ],
  },
  {
    url: "https://tempo.test", title: "Tempo — project management",
    pages: [
      { path: "/", title: "Tempo project management", headings: ["Plan, track and ship", "Features"],
        body: "Tempo helps a team plan the next sprint, track every task and ship on time. Features include templates, timelines, a login with single sign-on, and integrations with your tools. Dart through your backlog with keyboard shortcuts. Spit out a report in one click." },
      { path: "/signup", title: "Sign up — Tempo", headings: ["Create your account", "Onboarding"],
        body: "Signup takes a minute. Onboarding walks you through your first project. Paste your team's emails and we invite them. Here is what we need from you." },
      { path: "/tech", title: "Tech at Tempo", headings: ["How we build", "Our stack"],
        body: "Our tech stack, our tools and how we cram a lot into a small team. We care about the mind of the person reading the code. Coal-fired servers are a joke, not a plan." },
    ],
  },
  {
    url: "https://folk.test", title: "Folk — type foundry",
    pages: [
      { path: "/", title: "Folk type foundry", headings: ["Typefaces drawn by hand"],
        body: "Folk draws typefaces by hand and ships them as variable fonts, with italics and small caps." },
      // "manifesto" is only in this page's path.
      { path: "/manifesto", title: "Why we draw letters", headings: ["Slow letters"],
        body: "Letters drawn slowly read well for a long time. We would rather ship one family a year." },
    ],
  },
]

/** Real words a person plausibly searches a design library for, each one or two edits from a word the library has. */
export const REAL: { word: string; near: string; kind: string }[] = [
  { word: "black", near: "back", kind: "colour" },
  { word: "warm", near: "worm", kind: "colour" },
  { word: "cool", near: "cook", kind: "colour" },
  { word: "dark", near: "dart", kind: "tone" },
  { word: "bold", near: "bolt", kind: "style" },
  { word: "mint", near: "mind", kind: "colour" },
  { word: "sage", near: "save", kind: "colour" },
  { word: "rose", near: "role", kind: "colour" },
  { word: "teal", near: "team", kind: "colour" },
  { word: "navy", near: "nav", kind: "colour" },
  { word: "gold", near: "good", kind: "colour" },
  { word: "silver", near: "sliver", kind: "colour" },
  { word: "cream", near: "cram", kind: "colour" },
  { word: "pastel", near: "paste", kind: "colour" },
  { word: "grid", near: "grip", kind: "layout" },
  { word: "card", near: "care", kind: "layout" },
  { word: "flat", near: "float", kind: "style" },
  { word: "soft", near: "sort", kind: "style" },
  { word: "clean", near: "clear", kind: "style" },
  { word: "calm", near: "call", kind: "mood" },
  { word: "airy", near: "air", kind: "mood" },
  { word: "bento", near: "bent", kind: "layout" },
  { word: "split", near: "spit", kind: "layout" },
  { word: "hero", near: "here", kind: "layout" },
  { word: "glow", near: "grow", kind: "tone" },
  { word: "glass", near: "grass", kind: "style" },
  { word: "cute", near: "cut", kind: "mood" },
  { word: "loud", near: "load", kind: "mood" },
  { word: "punchy", near: "punch", kind: "mood" },
  { word: "sleek", near: "sleep", kind: "style" },
  { word: "busy", near: "bus", kind: "layout" },
  { word: "funky", near: "funny", kind: "mood" },
  { word: "edgy", near: "edge", kind: "mood" },
  { word: "cozy", near: "copy", kind: "mood" },
  { word: "techy", near: "tech", kind: "mood" },
  { word: "minimal", near: "minimum", kind: "style" },
  { word: "elegant", near: "element", kind: "style" },
  { word: "vintage", near: "vantage", kind: "style" },
  { word: "planet", near: "plan", kind: "word" },
  { word: "plant", near: "plan", kind: "word" },
  { word: "lamp", near: "lamb", kind: "word" },
  { word: "coat", near: "cart", kind: "word" },
  { word: "food", near: "good", kind: "word" },
  { word: "pets", near: "pet", kind: "word" },
  { word: "wine", near: "wire", kind: "word" },
  { word: "sharp", near: "share", kind: "style" },
  { word: "loom", near: "look", kind: "brand" },
  { word: "canva", near: "canvas", kind: "brand" },
  { word: "framer", near: "frame", kind: "brand" },
  { word: "spline", near: "spine", kind: "brand" },
  { word: "rive", near: "river", kind: "brand" },
  { word: "fork", near: "folk", kind: "site name" },
]

/** Misspellings of words the library has, with the word meant. */
export const TYPOS: { typo: string; meant: string }[] = [
  { typo: "gren", meant: "green" },
  { typo: "purpel", meant: "purple" },
  { typo: "dashbaord", meant: "dashboard" },
  { typo: "pricng", meant: "pricing" },
  { typo: "carrers", meant: "careers" },
  { typo: "testimonails", meant: "testimonials" },
  { typo: "navgation", meant: "navigation" },
  { typo: "onbaording", meant: "onboarding" },
  { typo: "typograhpy", meant: "typography" },
  { typo: "illustartion", meant: "illustration" },
  { typo: "chekout", meant: "checkout" },
  { typo: "portfolo", meant: "portfolio" },
  { typo: "webiste", meant: "website" },
  { typo: "footr", meant: "footer" },
  { typo: "headr", meant: "header" },
  { typo: "gradeint", meant: "gradient" },
  { typo: "colr", meant: "color" },
  { typo: "palete", meant: "palette" },
  { typo: "sigup", meant: "signup" },
  { typo: "integratons", meant: "integrations" },
  { typo: "analytcs", meant: "analytics" },
  { typo: "brnad", meant: "brand" },
  { typo: "templtes", meant: "templates" },
  { typo: "feautres", meant: "features" },
  { typo: "serach", meant: "search" },
  { typo: "compsot", meant: "compost" },
  { typo: "garedn", meant: "garden" },
  { typo: "delivry", meant: "delivery" },
  { typo: "manifsto", meant: "manifesto" },
]

/** Misspellings of the library's site names, with the name meant. */
export const NAME_TYPOS: { typo: string; meant: string }[] = [
  { typo: "kilm", meant: "kiln" },
  { typo: "tmpo", meant: "tempo" },
  { typo: "ledgr", meant: "ledger" },
  { typo: "orchrd", meant: "orchard" },
]

/** Captures LIBRARY the way the capture agent would. */
export async function loadSpellingLibrary(database: D1Database) {
  for (const site of LIBRARY) {
    const ref = await db.createReference(database, { url: site.url, mode: "crawl", notes: null })
    const job = (await db.claimJob(database))!
    for (const [ord, p] of site.pages.entries()) {
      await db.addPage(database, ref.id, job.lease, {
        url: site.url + p.path, path: p.path, title: p.title, ord, desktopKey: null, desktopThumbKey: null, desktopWidth: null, desktopHeight: null,
        mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null, snapshotKey: null, stylesKey: null, tokens: null, animations: [],
        text: { body: p.body, headings: p.headings, siteName: null },
      })
    }
    await db.completeJob(database, ref.id, job.lease, { title: site.title, description: null, favicon: null, coverKey: null, tokens: null })
  }
}
