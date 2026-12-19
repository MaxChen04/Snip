# Public site (usesnip.dev)

Only the maintainer needs this. Self-hosted copies never deploy the public site. Back to the [README](../README.md).

## Architecture

`web/site` builds the public site as two client entries: the home entry and the docs/compare entry. Every route still gets its own prerendered HTML with its title, description, canonical URL, Open Graph tags and JSON-LD, including its FAQ where the route has one, then the matching entry hydrates it. The two-entry split keeps docs and comparison pages off the home entry's motion, hero and Watch chunks. `/guide` is no longer a public page; the self-hosted app keeps its own guide.

`web/site/public` is the site's public directory, separate from the app's `web/public`. It holds `robots.txt`, `speculation-rules.json`, `.well-known/security.txt`, `og.jpg` and the self-hosted fonts. Moving the site's security.txt and social image here keeps the self-hosted app from advertising `usesnip.dev`'s security contact or serving its social image. The build copies this directory, `_headers`, `_redirects` and the generated agent files into `dist-site/`.

It deploys as the assets-only `snip-site` project (`web/site/`), separate from the app Worker, and binds only `usesnip.dev`. `www.usesnip.dev` is a proxied placeholder record with a zone redirect, not a second site custom domain. There is no site Worker script, asset binding or `run_worker_first`, including for unknown URLs. [Cloudflare serves static asset requests free and unlimited](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/). Workers Logs are disabled for this project.

`web/site/_redirects` uses single-hop permanent redirects: `/docs` and `/docs/` to `/docs/install`, `/guide` and `/guide/` to `/docs/install`, and `/og.png` to `/og.jpg`, all `301`.

## Headers and CSP

`web/site/_headers` is copied only into `dist-site/`. Cloudflare's [native header rules](https://developers.cloudflare.com/workers/static-assets/headers/) preserve the site's security headers without running code. Every response gets HSTS for two years, `nosniff`, a strict referrer policy, `X-Frame-Options: DENY`, a restrictive Permissions Policy, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin` and the Speculation Rules header:

```text
Content-Security-Policy: default-src 'none'; script-src 'self' https://static.cloudflareinsights.com; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://cloudflareinsights.com; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; upgrade-insecure-requests
```

The strict policy has no external font origins. `/site/*` images are cross-origin so they can be embedded elsewhere; `/site/fonts/*` is same-origin and cached immutably. `/og.jpg` is cross-origin for social previews. `/llms.txt`, `/llms-full.txt`, `/docs/*.md` and `/alternatives/*.md` are readable across origins for agents. `/speculation-rules.json` is served as `application/speculationrules+json`, and `/404.html` sends `X-Robots-Tag: noindex`.

The `# prerender-links` marker at the bottom of `_headers` is where `prerender-site.mjs` appends per-route `Link:` preload headers for `/`, `/docs/*` and `/alternatives/*`. Keep the marker when editing the file.

Hashed `/assets/*` files cache for one year with `immutable`; `/site/*` images and `/og.jpg` cache for one day. Repeat visits reuse those images, but an image replacement can take up to a day to reach returning visitors. Keep `clipboard-write` allowed in `Permissions-Policy` (the default when it is not listed): the docs copy buttons call `navigator.clipboard.writeText`.

## Speculation Rules

`_headers` sends `Speculation-Rules: "/speculation-rules.json"`. The rules prefetch same-origin documents with `eagerness: "moderate"` and prerender them with `eagerness: "conservative"`, limited to `/`, `/docs/*` and `/alternatives/*`. `/llms*.txt`, `/*.md`, `/*.xml` and `/*.json` are excluded so agents and crawlers do not trigger navigation speculation. Prerender starts on pointerdown or click, so a normal click can reuse the prerendered page without speculatively fetching every link on idle.

## Fonts and analytics

The site fonts are self-hosted with the site's public assets and served from `/site/fonts/*`. No HTML or CSS may reference `fonts.googleapis.com`, `fonts.gstatic.com`, `api.fontshare.com` or `cdn.fontshare.com`; `bench-site.mjs` fails the build if one reappears. A new font release gets a new URL (or a new build), and `/site/fonts/*` is immutable and same-origin.

Cloudflare Web Analytics is enabled for the zone as cookieless RUM. The dashboard can inject the beacon at the edge, which the CSP permits. If the token is supplied at build time instead, set `VITE_CF_BEACON_TOKEN`; the site emits the same `static.cloudflareinsights.com` script and connects to `cloudflareinsights.com`. Web Analytics does not set cookies or use client-side storage for the beacon.

## Crawlers and agent files

`web/site/public/robots.txt` explicitly allows search engines (`Googlebot`, `Bingbot`, `Applebot`), AI search and retrieval (`OAI-SearchBot`, `ChatGPT-User`, `PerplexityBot`, `Perplexity-User`, `Claude-SearchBot`, `Claude-User`, `DuckAssistBot`) and AI training (`GPTBot`, `ClaudeBot`, `Google-Extended`, `CCBot`, `Applebot-Extended`, `Meta-ExternalAgent`, `Amazonbot`, `Bytespider`). `User-agent: *` also gets `Allow: /`. The file declares `https://usesnip.dev/sitemap.xml` and points agents at `https://usesnip.dev/llms.txt`.

The build generates `llms.txt`, `llms-full.txt`, one Markdown copy per docs page and one per comparison page. Those files are served with CORS `*` so agents and other tools can read them.

## Comparison pages

The home page, its FAQ and `/alternatives/mobbin`, `/alternatives/cosmos` and `/alternatives/refero` ship in PR #117. Comparison routes use the docs/compare entry: the same 45 KB brotli JS budget as docs, and no `motion`, `hero-app-window` or `watch-snip-work` chunks. Each comparison page carries `Organization`, `WebSite`, `TechArticle`, `BreadcrumbList` and `FAQPage` JSON-LD; the home page carries `Organization`, `WebSite`, `SoftwareApplication` and `FAQPage`.

## CI budgets

`web/scripts/bench-site.mjs` is the source of truth for build quality. Its static mode checks every sitemap route, JSON-LD types, entry JS budgets, forbidden home chunks on docs and comparison routes, security headers, redirects, CORS, robots.txt, security.txt, Speculation Rules, self-hosted fonts and orphan files. It exits `1` on any failure; `--warn-only` is for local experiments.

CI in `.github/workflows/check.yml` runs:

```bash
npm run build -w web
npm run build:site -w web
node web/scripts/generate-llms.mjs --outDir web/dist-site --check
node web/scripts/bench-site.mjs --assert-static
```

The `browser` check aggregates five sharded `browser-tests` jobs (running `web/scripts/run-browser-tests.mjs`, with `far-view.browser.test.ts` isolated on shard 5), two `site-load` jobs (`mobile` and `desktop`, `--load --runs=3`), and `site-runtime-csp` (`--runtime --csp`). `--csp` visits every route in `sitemap.xml`, including `/alternatives/*`, and fails on any `securitypolicyviolation` or console error. Jobs that run `build:site` (`web-unit`, `browser-tests` shard 1, `site-load`, and `site-runtime-csp`) use `fetch-depth: 0` so `sitemap.xml` and `dateModified` use exact commit dates.

## Zone baseline

Configure these once in the `usesnip.dev` zone. `deploy:site` cannot set them.

- **SSL/TLS:** Always Use HTTPS on; Minimum TLS 1.2; SSL/TLS mode Full (strict). HSTS on with `max-age=63072000; includeSubDomains`; enable preload only after every subdomain is HTTPS.
- **Speed:** Early Hints off. A small static site does not need 103 responses, and they complicate header verification.
- **Scrape Shield:** Email Address Obfuscation off. It rewrites HTML and injects a script, which breaks the strict CSP and changes cached responses.
- **Security level:** Under Attack mode off; Browser Integrity Check on. Bot Fight Mode off: it injects a JS challenge that the CSP blocks, and the Free plan cannot exclude verified bots from it.
- **Analytics:** Web Analytics on, cookieless RUM only.
- **WAF:** enable the Free managed ruleset. Keep the five-custom-rule limit in mind. Keep the crawlers named in `robots.txt` reachable; do not add a `Skip` rule keyed on a raw `User-Agent`, which is spoofable. The single Free rate-limit rule is optional here because the site has no API.
- **DNS and email:** this site sends no mail, so publish records that only close forgery paths: SPF `v=spf1 -all` at the apex, DMARC `p=reject` at `_dmarc`, null DKIM at `*._domainkey` (`v=DKIM1; p=`), null MX (`0 .`), and CAA `issue` entries for `pki.goog`, `letsencrypt.org`, `ssl.com` and `sectigo.com`. Turn on DNSSEC and add the DS record at the registrar. The dashboard may reject the single-dot MX target; add it through the API if so.

## Screenshots and social images

Docs screenshots and `web/site/public/og.jpg` are public. Use the synthetic host `snip.example.workers.dev` and placeholder tokens; never capture a real owner link, account hostname, email address or account ID. A screenshot change uses a new `-v2` filename because `/site/*` is cached for a day. `og.jpg` stays at 2400×1260 to match the Open Graph tags, carries no EXIF or Photoshop metadata, and stays under 250 KB.

## www redirect

The `www` redirect lives in the Cloudflare zone, because the static assets `_redirects` format [does not support domain-level redirects](https://developers.cloudflare.com/workers/static-assets/redirects/). Configure and verify it before the first deploy:

1. In the `usesnip.dev` zone, open **Rules → Redirect Rules** and create a **Single Redirect** using a wildcard pattern.
2. Set **Request URL** to `http*://www.usesnip.dev/*`, **Target URL** to `https://usesnip.dev/${2}`, **Status code** to **301**, and enable **Preserve query string**. The second wildcard is the path; the first matches the optional `s` in HTTPS. This follows Cloudflare's [HTTP-and-HTTPS redirect example](https://developers.cloudflare.com/rules/reference/page-rules-migration/).
3. In **DNS → Records**, create a proxied `AAAA` record named `www` with content `100::` and TTL Auto. This placeholder needs no origin and exists only so the redirect rule runs. Keep only `usesnip.dev` in the site's Wrangler config; do not attach `www` as a custom domain. This follows Cloudflare's [documented proxied DNS setup](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/#redirect-between-www-and-root-domain).
4. Before deploying, check both `http://www.usesnip.dev/docs/install?source=redirect-check` and `https://www.usesnip.dev/docs/install?source=redirect-check`: each must return `301` with `Location: https://usesnip.dev/docs/install?source=redirect-check`. Confirm the apex does not redirect back. Do not deploy the assets-only build until this zone rule is active; otherwise `www` will serve duplicate pages instead of redirecting.

The zone rule is a one-time dashboard prerequisite, not created by this repository or by `deploy:site`.

```bash
cd web
npm run build:site      # writes dist-site/
npm run deploy:site     # needs `npx wrangler login` on an account that owns the usesnip.dev zone
```

For a local smoke check, build first, then run:

```bash
node web/scripts/bench-site.mjs --assert-static
```

It starts the static server from the same `_headers` and `_redirects`. Check `/`, `/docs/install`, `/alternatives/mobbin`, `/robots.txt`, `/speculation-rules.json`, `/llms.txt`, `/llms-full.txt`, `/docs/install.md`, `/alternatives/mobbin.md`, `/.well-known/security.txt` and `/og.jpg`. Expect `301` for `/docs`, `/docs/`, `/guide`, `/guide/` and `/og.png`; `/docs/install/` returns a trailing-slash redirect (`301`, `302`, `307` or `308`) to `/docs/install`. Expect the strict CSP and `Speculation-Rules` header, immutable `/site/fonts/*`, CORS on agent files, a custom 404 with `X-Robots-Tag: noindex`, and no external font origins in the prerendered HTML or built CSS.

The zone's `www` redirect cannot be tested by the local asset server; verify it on Cloudflare before rollout. After rollout, check the live redirects, the security.txt body, and the DNS records:

```bash
curl -sSI http://usesnip.dev/ | grep -i '^location: https://usesnip.dev/'
curl -sSI 'https://www.usesnip.dev/docs/install?source=redirect-check' | grep -i '^location: https://usesnip.dev/docs/install?source=redirect-check'
curl -sS https://usesnip.dev/.well-known/security.txt
curl -sS https://usesnip.dev/robots.txt
curl -sS https://usesnip.dev/speculation-rules.json
dig +short TXT usesnip.dev
dig +short TXT _dmarc.usesnip.dev
dig +short MX usesnip.dev
dig +short CAA usesnip.dev
dig +dnssec DS usesnip.dev
```

Confirm the site is serving asset traffic without script invocations in Cloudflare metrics.

Self-hosted copies don't need any of this; `npm run deploy` is still the only deploy for your own gallery.
