![Snip: snip the web, keep the good bits](docs/media/banner.png)

# Snip

A local-first agentic design gallery and design gallery MCP server. Paste a link in search to save that page, or that page and the pages it links to, and a capture agent on your machine records them, saving screenshots, computed styles, design tokens and motion for your coding agent to read back over MCP.

![Browsing the canvas, filtering to websites and opening a site scope in Snip](docs/media/browse.gif)

Website: [usesnip.dev](https://usesnip.dev) · License: [source-available](#license)

## Quick start

Snip runs on your machine. The gallery, the API and the capture agent all run from this checkout, and every capture is stored in its library folder. There is no account to create, no remote server to run and nothing to upload.

Use **Node 22.18 or later on the 22 line, or Node 24.11 or later on the 24 line**. The capture agent runs wherever Node and Playwright do (tested on macOS and Linux). Snip.app needs native arm64 Node and an **Apple Silicon Mac on macOS 14 or later**.

**On Linux** (or any computer that isn't a Mac) there is no app: the same setup stops after building the web app and Snip runs from two terminals instead, `npm run dev` and `npm run capture`, at http://localhost:5173 (see [terminal mode](#prefer-a-terminal) below).

```bash
git clone https://github.com/MaxChen04/Snip && cd Snip && npm run setup
```

Setup starts on the newest release, writes `web/.dev.vars` and `capture/.env` with generated secrets (it never overwrites existing ones), installs dependencies and the capture browser, creates the local database, and on a Mac installs Snip.app in /Applications, or ~/Applications if that isn't writable. Pass `npm run setup -- --install-dir <folder>` to install it somewhere else. To update later, run `npm run update` in the same folder (see [Updating](#updating)).

Snip.app is built and ad-hoc signed on your own Mac, so it isn't notarized by Apple. macOS opens an app you built yourself without the download warning; don't copy it to another Mac, run setup there instead.

`npm run app:dev:build` adds a separate **Snip Dev.app** with the blue blueprint icon and its own library, separate from Snip.app's. For a standalone Apple Silicon test build, use a [Snip Dev nightly](desktop/RELEASING.md#stable-and-snip-dev-in-one-repository).

Open **Snip** from Applications or the menu bar. Paste a link into search. Enter runs **Save page** (or opens the page if it's saved). **Save linked pages** saves it and the pages it links to, up to 25 in all. **More options** sets another page count, sign-in or board. The capture agent starts working, and pages appear as they finish. If something looks off, `npm run doctor` checks the checkout, config, capture browser and connection to the configured Worker. `npm run doctor -- --check` also probes the cloud library when cloud mode is enabled.

<a id="prefer-a-terminal"></a>Prefer a terminal and hot reload (or on Linux)? Run `npm run dev`, then `npm run capture` in a second terminal, and open http://localhost:5173. `npm run dev` checks for pending migrations and stops with instructions if your library needs an update. Vite options go after `--`, for example `npm run dev -- --host 127.0.0.1`.

## Use Snip on your other devices (cloud mode)

Optional. Everything above works without this. To read the library from another Mac or a browser, or to let a cloud agent such as Claude.ai reach it, copy the library into your own Cloudflare account.

In Snip.app, open **Cloud library → Enable cloud**. The app says what will copy before anything leaves the Mac. Then Cloudflare asks for two things, one time:

1. **Sign in and Allow.** Your browser opens on Cloudflare. Pick the account that should own the library.
2. **Turn on R2** if it has never been used there. Cloudflare asks for a card once; storage is still free up to 10 GB. Snip waits while you do it.

Snip creates the Worker, database, key-value store and bucket, deploys, copies the library and checks the result. A one-time owner link then opens in your browser and signs Snip.app in. There are no IDs to copy and no secrets to paste.

After that, every other browser or device signs in at **/sign-in** with its passkey; **Passkeys and devices** in the account menu adds or removes them.

A browser with no passkey yet opens **Cloud library → Sign in another browser** on the Mac that owns the library, which mints a one-time link to copy or open there. The link works once and expires in 10 minutes; the browser that opens it is signed in and can add its own passkey.

**One owner in this version.** The person who enabled cloud is the only person who can sign in, on their own devices. Sharing a library with a second person is planned for later, so there is no invitation, no allowlist and no second account to set up. Nothing in the setup asks for GitHub.

Capture stays on this Mac. A capture started from another device waits in the queue and shows **Waiting for the capture agent** until this Mac's capture agent checks in. The gallery card and every agent status use those exact words, whether the agent is busy or the Mac is asleep.

Already deployed Snip before this button existed? The setup recognises your own library. An empty one is adopted silently; one with references asks first and offers **Use that library** or **Stop**. Choosing to use it switches this Mac to the cloud library and leaves your local one on disk, listed as **This Mac's library** with a single **Switch back to it** action. [Cloud mode](docs/deploy.md) covers the copy, the two approvals, adoption, the command-line path, turning cloud off and the free-tier limits.

### Command line and agents

The button and the command line run the same provisioning engine. Use the CLI for a scripted setup, or hand the job to an agent:

```bash
npm run setup:cloudflare -- --check --json   # preflight only; changes nothing
npm run setup:cloudflare -- --yes --json     # enable cloud, never prompt
```

Each line of output is a JSON event. A `human` event carries a URL that only a person can open (Cloudflare's allow page, the R2 page, the owner link); the run pauses there. A `choice` event is a decision with consequences and exits 2 until you pick, so `--yes` never adopts an existing library: pass `--adopt-existing` when that is what you mean. A `needs_input` event exits 2 and names the flags to add. Every failure reported after a run starts carries `retryable`, so a script can tell a failure worth repeating from a final one: a transient Cloudflare problem is retried four times first and then reported as `CLOUDFLARE_TEMPORARY`. Nothing prompts, and no secret is ever typed into a chat.

The bare `npm run setup:cloudflare` means `setup`. Add any other command after `--`:

```bash
npm run setup:cloudflare -- status --json          # mode, URL, snapshot, last error; offline
npm run setup:cloudflare -- status --check --json  # also ask the cloud library whether it answers
npm run setup:cloudflare -- detach --json
npm run setup:cloudflare -- pull --json
npm run setup:cloudflare -- snapshot delete --confirm <basename>
npm run setup:cloudflare -- snapshot delete-export --confirm <basename>
npm run setup:cloudflare -- owner link --no-handoff
npm run setup:cloudflare -- delete-resources --confirm snip.<your-subdomain>.workers.dev
```

`status` never calls the network; `--check` is the one form that does, and then it says which surface answered. `--confirm` is the basename of the item being deleted (for `delete-resources`, the cloud URL's host), and a missing or different value changes nothing. `owner link --no-handoff` prints a one-time link for another device instead of opening it here, which is what the Cloud library window's **Sign in another browser** runs.

### Turning cloud off

**Cloud library → Turn off cloud** points this Mac back at its own local library, which stayed on disk the whole time. The cloud library is **not** deleted: it stays live at its address, and devices and agents signed in to it keep working. The dialog says that, and offers **Bring the cloud library back to this Mac** (or **Copy back now** later) to copy the cloud library down first.

**Delete cloud resources** is separate and destructive. **Sign out everywhere, including connected agents** ends every browser session, the app's session and every agent connected over MCP; all of them sign in or reconnect again. Passkeys stay registered.

### One Snip per account, workers.dev only

Snip keeps one library per Cloudflare account. A Worker named `snip` that is not a Snip is refused, with instructions to rename or delete it or choose another account. The address is always `https://snip.<your-subdomain>.workers.dev`; custom domains are not supported, because the passkey and MCP connections are bound to that address.

Installs set up earlier with GitHub sign-in keep working: their secrets stay in place and their GitHub logins can still sign in. A new install never configures GitHub.

## What it captures

- Desktop (1440px, or 1280/1920) and mobile (390px) full-page screenshots, in light or dark mode
- **Computed styles** per element (only values that differ from browser defaults, plus `::before`/`::after`), keyframes, `:hover` rules and CSS variables
- A **self-contained HTML snapshot**: linked and cross-origin CSS inlined, CSS-in-JS / CSSOM rules materialized, web fonts embedded, scripts stripped
- **Scroll recordings** per page and **hover recordings** for elements with hover effects, as WebM video
- Extracted **design tokens**: colors, fonts, type scale, spacing, radii, shadows, transitions
- **Page sections** with individual crops, plus bounded **live clips** for moving sections and alternate light/dark captures when the site responds to the color-scheme change
- **Motion measurements** from CSS transitions, CSS animations and Web Animations, with a per-site motion profile available to agents

Google pages behind a sign-in can be captured with your Google account, added once from Snip.app's account menu (**Add Google account**). Pages captured that way are marked as signed in; agents (MCP) and the .zip export skip them until you tick **Let agents and exports use these pages** in the site's details.

## Using it

Choose an **infinite canvas** or a **scrolling grid** with the **Canvas | Grid** switch at the bottom left of the gallery; Grid's tile size sits beside it. Search your saves or use the dock to filter by websites, pages, sections, animations or uploaded images.

On the canvas, **Arrow** opens a tile with one click or tap. Shift-click, Command-click, or drag across empty canvas to select tiles. **Hand** pans, even over a tile. Scroll to pan and pinch or Ctrl-scroll to zoom. **All saves** shows each item once and groups captures by site; a long page's tile shows up to its first two screens. Zoom out and each site gathers into a disc; click a disc to frame it, and zoom out again to return to the overview. With the lens on (<kbd>L</kbd>, or **Lens** by the zoom controls), the save under the pointer grows while you are zoomed out. Press <kbd>F</kbd> to frame selected tiles (or recenter with nothing selected). Drag a tile edge to move it, or drag an edge of a selected group to move it together. The library saves your arrangement, and Command-Z undoes your last move. Filters, search and site scopes have their own compact layouts and don’t change your arrangement.

Click the site chip on a tile or in its inspector to scope the same gallery to that website. The chip in search opens the site's details: notes, **Visit**, **Organize** (boards) and **More** (**Re-capture**, **Export as .zip**, **Delete reference**). Click its **×** to go back to where you entered, or to **All saves** if you opened a direct link.

- **Add** several links at once by pasting them into search (ones already saved are skipped), or with the **bookmarklet** (account menu → **Browser bookmarklet**). For images, click search and pick **Upload images**, or drop PNG, JPEG, WebP, GIF or AVIF files into the app.
- **Capture controls**: **Pause** waits for the current crawl page, and **Resume** picks up where it left off. **Cancel** immediately stops a queued or running capture (or a paused crawl), keeps completed pages and discards work in progress. Failed captures show a diagnosis and **Retry**. Re-capture asks before replacing captured pages.
- **Boards**: open **Boards** in the dock to arrange saved references and uploaded images on a free-form board, with sticky notes, groups, positioning and layer controls. Existing collection APIs remain compatible.
- **Inspector**: open a tile to inspect its **Sections**, **Assets**, **Tokens** or **Motion**; switch desktop/mobile and light/dark where captures are available. **Live** replays saved section clips, not the original website.
- **Notes**: record why you saved something. Notes are searchable, available over MCP and included in copied reference prompts.
- **Copy prompt**: use **Select** within a website to pick pages, animations and tokens and hand an agent the specific references, viewport, theme and sections you want it to use.
- **Export** a website as a .zip containing screenshots, HTML, styles, recordings and tokens.
- **Connect MCP** in the top bar shows setup for Claude, Codex, OpenCode, Cursor and other clients.
- Press <kbd>/</kbd> to search. A banner explains when captures are waiting for the capture agent. The account menu shows library storage use.

**Canvas inspector.** Open a saved page, switch between desktop and mobile, and look through its **Sections**, **Assets**, **Tokens** and **Motion**. Click **Full screen** for the viewer and its resizable sidebar, which adds **HTML** and **CSS** tabs where available. **Static** and **Live** are always shown, with a reason when Live isn't available.

![Inspecting a page on mobile, its tokens and motion, then opening the full-screen viewer](docs/media/viewer.gif)

**Design tokens.** Choose **Tokens** in the dock within a website to see its extracted colors, type, spacing, radii and shadows.

![Design tokens for a captured website](docs/media/tokens.png)

**Select and Copy prompt.** Pick pages, animations and tokens, then copy a prompt that points your agent at exactly those references over MCP. In the page viewer, **Add to prompt** keeps the viewport and theme you're looking at, and the checks in the Sections sidebar narrow it to those sections. The prompt names the capture run its ids came from; if you recapture the site later, the agent calls `resolve_selection` to find the same items again.

![Selecting pages and tokens and copying an agent prompt](docs/media/select.gif)

**Animations.** Scroll and hover recordings from every capture, in one feed.

![Browsing captured animations and playing a recording](docs/media/animations.gif)

## How it works

```
┌───────────────── your Mac ─────────────────┐
│ Snip.app: gallery, API and /mcp            │
│ D1 · R2 · KV: files in the library folder  │
│ capture agent: Playwright + Chromium       │
└────────────────────────────────────────────┘
        │  optional: Cloud library → Enable cloud
        ▼
┌───────── your Cloudflare account ──────────┐
│ the same Worker, app and library           │
│ D1 · R2 · KV in your account               │
│ capture still runs on your Mac             │
└────────────────────────────────────────────┘
```

Snip is one Worker in two places. Locally, Snip.app runs it from this checkout through Wrangler, with D1, R2 and KV as files in the library folder; the capture agent browses with Chromium on the same machine.

Capture runs locally because the free plans can't crawl sites: Cloudflare's free Browser Rendering allows 10 browser-minutes a day, and Vercel Hobby functions stop after 5 minutes. Queued references wait until the agent is running.

Cloud mode deploys the same Worker to your own Cloudflare account and copies the library into it, so other devices and cloud agents can reach it. Capture still runs on a Mac: the app points its capture agent at the cloud library after the move, and captures queued while the Mac is off show **Waiting for the capture agent**. See [SECURITY.md](SECURITY.md) for the full trust model.

## Connect your agent (MCP)

The MCP endpoint is `http://localhost:5173/mcp` when Snip runs on your Mac, and `https://snip.<your-subdomain>.workers.dev/mcp` in cloud mode. Locally, only agents on the same Mac can reach it while Snip is running. A cloud client such as Claude.ai needs the deployed URL, then signs in with your passkey and asks for your approval; locally there is no sign-in, just a consent screen.

```bash
claude mcp add --scope user --transport http snip http://localhost:5173/mcp
```

In Claude Code, run `/mcp`, pick **snip** and choose **Authenticate**.

Codex (the CLI, IDE extension and Codex desktop app share `~/.codex/config.toml`):

```bash
codex mcp add snip --url http://localhost:5173/mcp
codex mcp login snip
```

OpenCode (`~/.config/opencode/opencode.json` or a project `opencode.json`; note the `mcp` key and `type: "remote"`), then `opencode mcp auth snip`:

```json
{ "mcp": { "snip": { "type": "remote", "url": "http://localhost:5173/mcp" } } }
```

**Or install the Snip plugin** (stable Snip on this Mac; not Snip Dev, which serves its library on port 5273). It connects the same server at `http://localhost:5173/mcp` and adds a `snip` skill that tells the agent which tool answers which request. The marketplace is this repository.

```bash
# Claude Code
claude plugin marketplace add MaxChen04/Snip
claude plugin install snip@snip
# Codex
codex plugin marketplace add MaxChen04/Snip
codex plugin add snip@snip
codex mcp login snip
# Google Antigravity
agy plugin install https://github.com/MaxChen04/Snip
```

The plugin lives in [plugins/snip](plugins/snip) and ships coexisting manifests: portable Agent Plugins 1.0.0 (`plugin.json`, `mcp.json`, `assets/icon.png`), Claude Code (`.claude-plugin/plugin.json`, `.mcp.json`), Codex compatibility (`.codex-plugin/plugin.json`), and native Google Antigravity (`.antigravity-plugin/plugin.json`, `mcp_config.json`), sharing one `skills/snip/SKILL.md`, `README.md` and `LICENSE`. In cloud mode or Snip Dev (port 5273), add the server by URL instead: the plugin always points at `http://localhost:5173/mcp`.

For cloud agents, turn on cloud mode and add your deployed `https://snip.<your-subdomain>.workers.dev/mcp` URL as a custom connector or remote MCP server (never localhost). In **Claude.ai or Claude Desktop**, open **Settings → Connectors → Add custom connector**; in **ChatGPT or Codex**, add a custom MCP server or run `codex mcp add snip --url <url>`; in **Google Antigravity**, add it under **Plugins → Installed → MCP Servers → + Custom** or with `agy mcp add --type http snip <url>`. Snip supports open RFC 7591 dynamic client registration, so Claude.ai (`https://claude.ai/api/mcp/auth_callback`) and Antigravity (`https://antigravity.google/oauth-callback`, `https://antigravity.google.com/oauth/callback`) register automatically. The client signs in with your passkey when it connects.

<img src="docs/media/connect-mcp.png" alt="Connect MCP dialog" width="420">

The **Connect MCP** button in the app's top bar shows these steps with your own URL filled in. The general-purpose tools are below; the local endpoint also advertises `get_cloud_setup_status` for cloud setup and pull.

| Tool | What it does |
| --- | --- |
| `search_references` | Ranked website search across site names and domains (typos tolerated), notes, page types, titles, section labels, captured text and more; filter by collection or domain |
| `get_reference` | One reference in bounded parts: `overview`, `pages`, `animations`, `tokens` (optionally one `token_group`, paginated). `full` is the legacy everything-at-once read |
| `get_page` | One page: signed screenshot URLs with coverage, a token summary, an optional inline viewport image and optional HTML in chunks. With `include_html: true`, `html_find` tries to return the element around a phrase, or gives a bounded snippet or reports no match |
| `get_page_styles` | Valid, bounded computed styles: summary, filtered elements, keyframes, hover rules, font faces, CSS variables |
| `get_motion_profile` | How a site moves: named motion tokens, easing curves and durations by use (each curve's shape described), staggers, entrance animations, hover timings, the animation tech found, and which motion is only pixels (canvas, WebGL) |
| `get_animation` | One animation: a manifest (timing provenance, sampled frames, the element's observed styles) plus a contact sheet or a single frame, and a link to the recording |
| `resolve_selection` | Finds a copied prompt's items in the current capture after a recapture: new page and animation ids, sections by label, whether the picked viewport and theme still exist, and whether copied token values are stale |
| `search_pages` | Ranked page search across site names (typos tolerated), page types (pricing, careers, blog, docs...), titles, headings, section labels, notes and captured text, with misspelled words corrected; with a collection, searches its saved pages and the pages of its websites |
| `search_animations` | Scroll and hover animations across all references |
| `get_capture_status` | Job state, last progress and when the capture worker last checked in, with a suggested poll delay |
| `wait_for_capture` | Waits up to 40s (max 50) for a capture, then returns the finished capture (page thumbnails, gallery link, page ids) or says whether to call again. For clients without MCP Tasks |
| `list_collections` | Collections (boards in the app) with website and page counts and a link to each |
| `add_reference` | Queue a URL (`single` or `crawl`) for capture, with optional notes and color scheme. A URL that's already saved returns the saved reference unless `allow_duplicate`. With MCP Tasks it runs as a background task (see below) |
| `set_reference_notes` | Replace a website's note (why it was saved) |
| `create_collection` | New collection |
| `set_collection_membership` | Add or remove a whole website from a collection |
| `set_page_collection_membership` | Add or remove individual pages from a collection |

### Ask your agent to capture a site

Say "use Snip to capture linear.app" (or "crawl and gallerize it"). The agent calls `add_reference`, Snip captures in the background on your Mac, and when it finishes the agent gets a few page thumbnails and a link to the gallery.

- **Clients with [MCP Tasks](https://modelcontextprotocol.io/extensions/tasks/overview)** (Claude Code 2.1.319 or later, in an interactive session): the call becomes a task. Claude Code moves it to the background right away and tells Claude when the capture is done, so you can keep working. Cancelling the task stops the capture at once, like **Cancel** in the app; pages already saved are kept and the task ends as cancelled. A task belongs to one capture run: if you press **Re-capture** while it's open, the old task ends as cancelled and the agent can follow the new run with `wait_for_capture`.
- **Other clients** (Codex, Cursor, `claude -p`, and any client that doesn't declare Tasks on the call): `add_reference` returns the reference and the agent calls `wait_for_capture` until it reports `done`. Each call returns within 50 seconds, under Codex's default 60-second tool timeout.

Snip returns a task only to a client that declares the `io.modelcontextprotocol/tasks` extension on that request, as the Tasks spec requires. A client that declares it must be able to read a task result: with the official TypeScript SDK that means version 2.6.0 or later with `TasksClientExtension` (`@modelcontextprotocol/client/ext/tasks`); declaring the capability by hand on an earlier SDK makes `callTool` reject the task. Asking for the same URL again while its capture is queued or running returns that same capture (the same task, or the same reference with `alreadyQueued`), so retrying after a lost answer never queues a second one.

Snip or `npm run capture` must be running. If no capture agent has checked in recently, `add_reference` answers right away and the agent asks you to start it.

Normal successful tool results carry the same JSON as text and as `structuredContent`; text errors and task envelopes don't follow that format. Bounded lists are capped by item count and bytes and say what they left out and how to continue; the legacy full reference read can be larger. Recordings are WebM video (older captures have GIFs), which most models can't watch, so captures also store sampled frames and a contact sheet per animation. `get_animation` gives the recording's signed URL under `recording`; its `gif` representation inlines older GIFs. File URLs returned by the MCP are signed and expire after 24 hours.

`get_page(include_styles: true)` points to `get_page_styles` rather than returning styles. `get_reference` without `part` still returns the full legacy result.

## Capture agent options (`capture/.env`)

| Variable | Default | |
| --- | --- | --- |
| `SNIP_URL` | `http://localhost:5173` | Your local app. In cloud mode the app points it at your Worker automatically |
| `CAPTURE_TOKEN` | | Must match `web/.dev.vars` (or the cloud Worker's secret) |
| `CHROMIUM_PATH` | Playwright's headless shell | Use your installed Chrome instead (highest precedence; wins over `HEADLESS` and `SNIP_CAPTURE_BROWSER`; enforces the document popup sandbox) |
| `SNIP_CAPTURE_BROWSER` | `shell` | Experimental source-only selector (`shell` or `chromium`). `chromium` requires Apple Silicon, macOS 14+, ≥24 GiB RAM, and one active lane (observed +530–619 MiB physical footprint on motion/live pages; install via `npx playwright install chromium`). Packaged releases stay `shell`-only. |
| `POLL_SECONDS` | `5` | Queue poll interval |
| `HEADLESS` | `true` | `false` to watch the browser |
| `DISMISS_POPUPS` | `true` | `false` keeps cookie banners and popups in captures |
| `SCROLL_FPS` | `30` | Scroll recording frames per second (5–50) |
| `SCROLL_STEP` | `40` | Pixels scrolled per scroll recording frame (min 8) |
| `SCROLL_MAX_FRAMES` | `360` | Frame cap per scroll recording; long pages take bigger steps |
| `SNIP_VIDEO_QUANTIZER` | `34` | Video quality, integer 0 (best, biggest) to 255 (smallest); hover and default WebM recordings |
| `SNIP_SCROLL_QUANTIZER` | `72` | Scroll WebM quality, integer 0–255 (overrides `SNIP_VIDEO_QUANTIZER` for scroll recordings only) |
| `SHEET_FRAMES` | `9` | Frames sampled per animation for its contact sheet (2–16) |
| `SHEET_WIDTH` | `1536` | Max contact sheet width in px |
| `BROWSER_IDLE_SECONDS` | `120` | Seconds Chromium stays open after the last capture |
| `ALLOW_PRIVATE_URLS` | `false` | `true` lets the agent capture localhost and private-network sites (your own dev servers). Off so an agent connected over MCP can't make your machine capture internal pages |

`npm run once -w capture` drains the queue and exits.

When a capture runs with `SNIP_CAPTURE_BROWSER=chromium`, `CHROMIUM_PATH`, or `HEADLESS=false`, site documents are sandboxed with a browser-enforced `Content-Security-Policy` via bounded CDP `Fetch.fulfillRequest` streaming (16 MiB per document, 32 MiB aggregate per job) that blocks auxiliary popup windows before creation. Because `Fetch.fulfillRequest` does not preserve loopback address-space metadata, cross-port `127.0.0.1`/`localhost` iframes and fetches on local dev servers captured with `ALLOW_PRIVATE_URLS=true` fail with `ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS`; use `SNIP_CAPTURE_BROWSER=shell` for those local sites. To roll back, unset `CHROMIUM_PATH` and `HEADLESS=false`, set `SNIP_CAPTURE_BROWSER=shell` (or unset it), and restart the capture agent.

## Running from source

```bash
npm run setup -- --main                           # config, dependencies, database and (on a Mac) Snip.app; follows main
npm run dev                                       # check migrations, then http://localhost:5173

# second terminal
npm run capture
npm run doctor                                    # check the setup and ping the configured Worker
npm run doctor -- --check                         # also probe the cloud library, when enabled
```

`DEV_LOGIN` in `web/.dev.vars` skips sign-in on localhost, so the app never asks you to log in while you work. It is the name you appear as. Never set it on a deployed Worker. [Snip.app](docs/mac-app.md) runs this same checkout as a menu-bar app.

## Updating

When a new release is out, run this from the checkout you set up for a source-backed **Snip.app**. In cloud mode it also migrates and redeploys the cloud Worker, so the two never drift apart.

```bash
npm run update
```

It quits Snip.app gracefully (active captures finish first), fast-forwards to the newest `vX.Y.Z` release, runs `npm ci` when dependencies changed, installs the capture browser, backs up and migrates the local database, rebuilds the web app, and rebuilds Snip.app when its desktop code changed. It reopens the installed app if it was running or you pass `--relaunch`. In cloud mode it applies remote migrations and deploys the new Worker before capture restarts. It preserves your config and library. npm lockfile churn is reset automatically; other tracked edits block the update unless you pass `--stash`. Stop any terminal `npm run dev` or `npm run capture` first. If a step fails, fix the error and run `npm run update` again. `--full` reruns every step even when you're already up to date.

Updates only move forwards. A checkout that is already newer than the newest release (for example one that followed `main` before releases existed) stays where it is until a newer release, and says so. To get every change as it lands, run `npm run update -- --main` once; that checkout then follows `main`, and `npm run update -- --stable` switches it back to releases.

To run it from any folder, add an alias to `~/.zshrc`:

```bash
alias snip-update='npm --prefix /path/to/Snip run update'
```

Source-backed Snip.app checks GitHub hourly and on wake if a check is due. When a newer release is out it shows a notification and an **Update Snip to vX.Y.Z…** menu item (**Update Snip (N new)…** on `main`); **Update now** opens Terminal and runs the same command. Checks follow your checkout's `origin` remote, so forks update from their own releases.

Packaged **Snip Dev** nightlies can offer a download, but install it manually; manual betas don't check for updates. Let captures finish, quit Snip Dev, and back up its profile, library and current app bundle before replacing it. Verify the new archive's version, app identity and checksum, then replace only **Snip Dev.app**, not **Snip.app**. Relaunch so the packaged app applies any pending migrations to its local library. See [release details](desktop/RELEASING.md).

## Checks

Local checks:

```bash
npm run typecheck
npm run build -w web
npx playwright install chromium # needed by the capture and UI browser tests
npm test               # core (web and capture), desktop app tests, and UI browser tests
npm run test:browser   # gallery and Cloud library browser suites, built once and run concurrently against shared servers
```

CI splits `core` into parallel jobs (`migration-history`, `web-unit`, `capture-unit`, `capture-browser`, `desktop-unit`), splits `browser` into five weighted `browser-tests` shards (`far-view` isolated on shard 5) plus `site-load` (mobile/desktop) and `site-runtime-csp` behind path-gated aggregator checks, and runs native Mac checks and standalone builds in parallel. Docs-only pull requests skip the code and web jobs. `npm run test:desktop` runs the Mac app smoke test locally.

## Stack

- `web/`: Vite + React 19 + Tailwind v4, **shadcn/ui** with the **SortUI** registry (`src/components/ui`, restyled with tactile surfaces), **Hugeicons**, Hono on Cloudflare Workers, D1, R2, `@cloudflare/workers-oauth-provider`, MCP via `@modelcontextprotocol/server`.
- `capture/`: Node 22+ + Playwright. Recordings are VP9 WebM encoded with WebCodecs in the capture browser; `sharp` (libvips) encodes the GIF fallback.
- `desktop/`: Electron menu-bar app for Apple Silicon Macs ([Snip.app](docs/mac-app.md)).
- `web/site/`: the static [public site](docs/public-site.md) on usesnip.dev.

## Known limits

- The canvas loads at most 400 items per feed and displays a notice when capped; search narrows the feed to find older saves.
- Not every page has live clips or an alternate theme. Older captures need to be recaptured to gain newer section and motion data.
- Cloud mode is single-owner and still requires this Mac to capture sites; it is not a hosted capture service.
- Full-page screenshots are capped at 16,000px tall (Chromium's texture limit).
- Crawls stay on the same hostname (with or without `www.`) and ignore query strings.
- Sites behind bot walls capture whatever the browser is shown. Cookie banners with an obvious "Accept" button are dismissed.
- Hover recordings pick up to 6 elements per page from `:hover` rules and transitions; shared nav/footer effects are recorded once per site.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md); first-time contributors sign a short [CLA](CLA.md) by commenting on their PR. Report security issues privately ([SECURITY.md](SECURITY.md)).

Use the [discovery evals](qa/discovery/README.md) to measure retrieval and the [agent task evals](qa/agent-tasks/README.md) to exercise MCP end to end against a synthetic library.

## License

Snip is source-available under the [Apache License 2.0 with the Commons Clause](LICENSE). You can use, self-host, modify and fork it for free, including at work. You can't sell it: no paid product, hosted service or paid support whose value comes mainly from Snip. Third-party material keeps its own license; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
