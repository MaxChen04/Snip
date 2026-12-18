import { test } from "node:test"
import assert from "node:assert/strict"
import { chromium } from "playwright"
import { dismissBanners } from "../src/capture"

// A chat or support widget pinned over the page (Stripe's "5 sales reps available · Chat now" card, an Intercom launcher) is not
// the site's design and is left out of the screenshots, like a cookie banner. Fixed bars that are part of the site stay.

const PAGE = `<!doctype html><title>Chat widgets</title><style>body{margin:0;font:16px sans-serif}main section{height:700px}</style>
<body>
<main>
  <section id="hero"><h1>Payments infrastructure</h1><p>Talk to sales about your business.</p><a href="/contact">Chat with sales</a></section>
  <section><h2>Products</h2></section>
</main>
<div id="stripe-like" class="_notifications-shell_3s8oc_1" style="position:fixed;left:0;right:0;bottom:0;height:164px;z-index:9999">
  <div style="position:absolute;right:16px;bottom:60px;width:336px;padding:16px;background:#fff">
    <p>5 sales reps available</p><p>We're here to discuss your business needs.</p><button aria-label="Close">×</button>
  </div>
  <button style="position:absolute;right:16px;bottom:16px">Chat now</button>
</div>
<div id="intercom-container" style="position:fixed;right:20px;bottom:20px;width:60px;height:60px"><button aria-label="Open Intercom Messenger">💬</button></div>
<iframe id="chat-frame" title="Chat window" style="position:fixed;left:20px;bottom:20px;width:80px;height:80px;border:0"></iframe>
<nav id="tab-bar" style="position:fixed;left:0;right:0;bottom:0;height:56px;display:flex;gap:8px;background:#eee"><a href="/">Home</a><a href="/search">Search</a><a href="/chat">Chat</a><a href="/me">Me</a></nav>
<div id="cta-bar" style="position:fixed;left:0;right:0;bottom:56px;height:48px;background:#333;color:#fff"><a href="/start">Start your free trial</a></div>
<div id="talk-bar" style="position:fixed;left:0;right:0;bottom:104px;height:48px;background:#111;color:#fff">Ready to scale? Talk to sales <button>Start now</button></div>
<div id="player" style="position:fixed;left:0;bottom:160px;width:600px;height:64px;background:#222;color:#fff">Now playing: Fireside Chat #42 <button>Play</button><button>Pause</button></div>
<div id="product-bar" style="position:fixed;right:0;bottom:240px;width:500px;height:56px;background:#f5f5f5">Team Chat Pro — $8/user <button>Add to cart</button></div>
<div id="tabs" style="position:fixed;left:0;right:0;bottom:300px;height:50px;display:flex"><button>Home</button><button>Chat</button><button>Me</button></div>
<section class="beacon-container" id="in-flow"><h2>Beacon</h2><p>A section of the page whose class a support widget also uses.</p></section>
<div id="vendor-promo" style="position:fixed;left:0;right:0;bottom:360px;height:48px">Live chat for your website — free for 14 days <button>Start free trial</button></div>
<div id="share" style="position:fixed;left:8px;bottom:420px;width:48px;height:100px"><button aria-label="Share on Messenger">m</button><button aria-label="Share on X">x</button></div>
<div id="chat-widget-container" style="height:400px"><p>The site's own section under a widget's id.</p><div style="position:fixed;right:0;top:0;width:10px;height:10px"></div></div>
<div id="curly" style="position:fixed;right:110px;bottom:20px;width:220px;height:60px;background:#fff">We’re online! Ask us anything. <button>Open</button></div>
<a id="cta-link" href="/contact" style="position:fixed;right:20px;bottom:480px;padding:12px;background:#635bff;color:#fff">Chat with sales</a>
<aside id="side" style="position:fixed;right:0;top:0;bottom:0;width:240px;background:#fafafa"><h3>Live chat transcripts</h3></aside>
</body>`

test("chat and support widgets are hidden for the screenshot, and the site's own fixed bars and content are not", { timeout: 60_000 }, async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined })
  try {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      const page = await browser.newPage({ viewport })
      await page.setContent(PAGE)
      await dismissBanners(page)
      const shown = (id: string) => page.evaluate((id) => {
        const el = document.getElementById(id)!
        return getComputedStyle(el).display !== "none" && !el.closest("[data-snip-hidden]")
      }, id)
      for (const id of ["stripe-like", "intercom-container", "chat-frame", "curly"]) assert.equal(await shown(id), false, `${viewport.width}: ${id} is hidden`)
      for (const id of ["hero", "tab-bar", "cta-bar", "side", "talk-bar", "player", "product-bar", "tabs", "in-flow", "vendor-promo", "share", "chat-widget-container", "cta-link"]) assert.equal(await shown(id), true, `${viewport.width}: ${id} stays`)
      await page.close()
    }
  } finally {
    await browser.close()
  }
})
