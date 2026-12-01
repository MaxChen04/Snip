# Public site (usesnip.dev)

Only the maintainer needs this. Self-hosted copies never deploy the public site. Back to the [README](../README.md).

`web/` also builds the public site: the landing page, the docs (`/docs/*`) and the setup guide as static files, with GitHub CTAs instead of sign-in and no API behind them. It deploys as the assets-only `snip-site` project (`web/site/`), separate from the app Worker, and binds only `usesnip.dev`. `www.usesnip.dev` is a proxied placeholder record with a zone redirect, not a second site custom domain. There is no site Worker script, asset binding or `run_worker_first`, including for unknown URLs. [Cloudflare serves static asset requests free and unlimited](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/). Workers Logs are disabled for this project.

The build adds per-page titles, descriptions, canonical URLs, Open Graph tags, `og.jpg`, `robots.txt`, `sitemap.xml`, `/.well-known/security.txt` and a 404 page. Each `/docs/*` page keeps its own metadata; the `/guide` page remains for self-hosted builds and redirects to `/docs/install` on the public site. Trailing slashes redirect to the clean URL, and missing pages return the custom page with HTTP 404. `web/site/_redirects` adds `/docs` and `/docs/` to `/docs/install` (temporary while `/docs` has no index), `/guide` and `/guide/` to `/docs/install` (permanent), and `/og.png` to `/og.jpg` (permanent). There is no app API on this domain.

`web/site/_headers` and `web/site/_redirects` are copied only into `dist-site/`. Cloudflare's [native header rules](https://developers.cloudflare.com/workers/static-assets/headers/) preserve the site's security headers without running code. Hashed `/assets/*` files cache for one year with `immutable`; unversioned `/site/*` images and `og.jpg` cache for one day. Repeat visits reuse those images, but an image replacement can take up to a day to reach returning visitors. HTML and the other unversioned files retain Cloudflare's default revalidation behavior. Keep `clipboard-write` allowed in `Permissions-Policy`: the docs copy buttons call `navigator.clipboard.writeText`. The self-hosted app's build and caching are separate.

## Zone baseline

Configure these once in the `usesnip.dev` zone. `deploy:site` cannot set them.

- **SSL/TLS:** Always Use HTTPS on; Minimum TLS 1.2; SSL/TLS mode Full (strict). HSTS on with `includeSubDomains`; enable preload only after every subdomain is HTTPS.
- **Speed:** Early Hints off. A small static site does not need 103 responses, and they complicate header verification.
- **Scrape Shield:** Email Address Obfuscation off. It rewrites HTML and injects a script, which breaks a hash-only CSP and changes cached responses.
- **Security level:** Under Attack mode off; Browser Integrity Check on. Bot Fight Mode off: it injects a JS challenge that a hash-only CSP blocks, and the Free plan cannot exclude verified bots from it.
- **WAF:** enable the Free managed ruleset. Keep the five-custom-rule limit in mind. Match method, path or a header presence, never a raw `User-Agent` in a `Skip` rule; a User-Agent is spoofable. The single Free rate-limit rule is optional here because the site has no API.
- **DNS and email:** this site sends no mail, so publish records that only close forgery paths: SPF `v=spf1 -all` at the apex, DMARC `p=reject` at `_dmarc`, null DKIM at `*._domainkey` (`v=DKIM1; p=`), null MX (`0 .`), and CAA `issue` entries for `pki.goog`, `letsencrypt.org`, `ssl.com` and `sectigo.com`. Turn on DNSSEC and add the DS record at the registrar. The dashboard may reject the single-dot MX target; add it through the API if so.

## Screenshots and social images

Docs screenshots and `og.jpg` are public. Use the synthetic host `snip.example.workers.dev` and placeholder tokens; never capture a real owner link, account hostname, email address or account ID. A screenshot change uses a new `-v2` filename because `/site/*` is cached for a day. `og.jpg` stays at 2400×1260 to match the Open Graph tags, carries no EXIF or Photoshop metadata, and stays under 250 KB.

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

For a local smoke check, build first, then run `npx wrangler dev --config site/wrangler.jsonc --local`. Check:

- `/` and `/docs/install` return `200` with the security headers.
- `/docs` and `/docs/` return `302` to `/docs/install`; `/guide` and `/guide/` return `301` to `/docs/install`; `/og.png` returns `301` to `/og.jpg`.
- `/.well-known/security.txt` returns `200` as `text/plain` and its `Expires` date is in the future.
- A missing path, including `/api/me`, returns the custom page with `404`.
- One `/assets/` file and one `/site/` image return the cache lifetimes above.
- There is no application Worker script in the response or in the deployed version.

The zone's `www` redirect cannot be tested by the local asset server; verify it on Cloudflare before rollout. After rollout, check the live redirects, the security.txt body, and the DNS records:

```bash
curl -sSI http://usesnip.dev/ | grep -i '^location: https://usesnip.dev/'
curl -sSI 'https://www.usesnip.dev/docs/install?source=redirect-check' | grep -i '^location: https://usesnip.dev/docs/install?source=redirect-check'
curl -sS https://usesnip.dev/.well-known/security.txt
dig +short TXT usesnip.dev
dig +short TXT _dmarc.usesnip.dev
dig +short MX usesnip.dev
dig +short CAA usesnip.dev
dig +dnssec DS usesnip.dev
```

Confirm the site is serving asset traffic without script invocations in Cloudflare metrics.

Self-hosted copies don't need any of this; `npm run deploy` is still the only deploy for your own gallery.
