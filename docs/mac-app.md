# Snip.app (Apple Silicon Mac)

A clickable menu-bar app that runs your local Snip (gallery, local Worker API and capture agent) without a terminal. Back to the [README](../README.md).

## Build it

On **Apple Silicon with macOS 14 or later**, with native arm64 Node.js 22.18+ on the 22 line or 24.11+ on the 24 line (Intel and Rosetta are unsupported):

```bash
npm run setup      # config, dependencies and database, then installs Snip.app in /Applications
npm run app        # rebuild and reinstall Snip.app only
```

The normal app serves the built gallery and the existing local Worker API with file watching and the inspector disabled. It uses the same `web/.dev.vars`, `capture/.env` and `web/.wrangler/state` as local development; setup writes both config files with a shared `CAPTURE_TOKEN` and never overwrites them.

The menu bar shows whether capture is ready, busy, or disconnected. **Quit Snip** and **Stop web app** let capture finish before stopping its local API. **Force quit** explicitly interrupts unfinished work. Closing the window keeps capture available; the hidden gallery is released after two minutes and restores its selection, search and scroll state when reopened. Chromium loads only for an actual capture and closes after two idle minutes. Healthy empty-queue polling backs off to 10 seconds; adding or re-capturing from the app wakes it immediately. References queued elsewhere may wait up to that interval. Failed connections use retry backoff capped at one minute.

Service logs are capped at three 2 MiB files per service (12 MiB total), including backups; duplicate Wrangler debug-file logging is disabled. Local servers also default `X_LOCAL_OBSERVABILITY=false` so Miniflare does not accumulate local observability traces (set `X_LOCAL_OBSERVABILITY=true` only when diagnosing a disposable library); existing trace stores are never deleted at startup and can be quarantined offline with the [offline trace-quarantine runbook](offline-trace-quarantine.md). Electron's disposable HTTP disk cache has a 64 MiB budget. Captured library assets are retained until you delete them; idle cleanup does not delete your library. The hidden or minimized gallery is released after the grace period, unless a dialog has unfinished input. Minimized snapshot viewers unload their document and reload it when restored. Adjust `BROWSER_IDLE_SECONDS` in `capture/.env` for capture browser retention. Set `SNIP_WINDOW_IDLE_SECONDS` when launching Electron to change the window grace period (`0` disables window release).

The app runs this repo in place; `npm run update` keeps its web build and the app itself current. Rebuild the app manually only after moving the repo. It is ad-hoc signed for your own Mac and is not notarized for distribution. `npm run app:dev` uses Vite with hot reload for development (install desktop dependencies first with `npm ci --prefix desktop`). The installer verifies an existing app's identity, stages and verifies the new copy, and restores the old app if replacement fails. For a build without installation: `npm run build --prefix desktop -- --no-install`; `--out DIR` and `--install-dir DIR` support isolated builds and tests.

## Search models and config.json

In local mode Snip downloads its search models once, by itself, and keeps them on: theme search (bge-small and a re-ranker, 58 MB) and Search by look (CLIP, 155 MB). The main window shows **Downloading search models** while they download. If search can't use them, the account menu says so in one line until it can.

More accurate theme search (EmbeddingGemma, 346 MB, up to about 1.5 GB of memory) is off by default. To turn it on, quit Snip and create `config.json` in its data folder (`~/Library/Application Support/snip-desktop/` for Snip, `~/Library/Application Support/Snip Dev/` for Snip Dev):

```json
{ "accurateThemeSearch": true }
```

Snip reads the file when it starts and ignores keys it doesn't know. Set it to `false` and restart to turn the model off and delete its files; that is the only setting that deletes them (a new model version still replaces old files). Removing the key, or the file, turns the model off and keeps its files. If Snip can't use the file (it isn't valid JSON, or the value isn't `true` or `false`), nothing changes: the model stays on if it was on, and off if it was off, and the account menu says so in one line until the file is fixed and Snip restarts.

## Cloud library and cloud mode

**Cloud library…** in the account menu (also in the Snip and menu-bar menus) opens a small window that stays available in both modes. There is no Settings window: everything else is on by default. In local mode the window offers **Enable cloud** beside this Mac's library, shows any **Previous library** left by a copy-back, and can hand the job to an agent with **Copy prompt**.

In cloud mode it is organised as panels: **Cloud library** with the address, **This Mac's library**, **Previous library** and **Export** rows; **Access** with **Passkeys**, **Sign in another browser** and **Sign out everywhere, including connected agents**; **Turn off cloud**; **Let your agent do it**; and **Delete cloud resources**. The local row is **This Mac's library** with one action, **Switch back to it**, because enabling cloud never moves it; **Previous library** appears only after **Copy back now** or `pull`, and **Export** is setup's dump, which can only be deleted. Adopting a library that was deployed earlier lands in the same shape. [Cloud mode](deploy.md#what-the-cloud-library-window-lists) lists every row and its actions.

The main window is the cloud gallery in cloud mode and no longer has the local preload bridge; the Cloud library window stays reachable from its account menu and the menu bar, and shows the cloud address, the install steps and the local rows. Capture stays on this Mac and is pointed at the cloud library. Passkeys and devices are managed in the browser at `/passkeys`, linked from the Cloud library window.

**Add Google account** in the account menu (your initial, top right) opens a small pop-up; its **Add Google account** button opens your installed Google Chrome on Snip's own profile at Google's sign-in. Sign in as usual; Chrome may offer to save your password in that profile, which is up to you. Snip notices the signed-in page, saves a copy of only google.com's cookies and localStorage in an owner-only file, and closes Chrome. The file and the profile live in the app's own data folder under `~/Library/Application Support` (an `accounts` folder, never the library). Snip never sees your password. While the app runs, it renews the copy every 6 hours by loading your Google Account page with it in the background, and keeps the old copy if Google has signed you out. Google pages you add after that are captured signed in (**Use my Google account** in the Add dialog, on by default for Google pages); a capture Google has signed out of stops with **Sign in again** instead of saving a sign-in page, and Sign in again reopens the same Chrome profile so Chrome can fill in what it saved. **Remove** deletes the saved copy and the profile, with anything Chrome saved in it. The empty library offers the same step. Accounts are local mode only: in cloud mode any signed-in browser can queue a capture, so the capture agent is not given the saved sign-in there and the account menu doesn't offer it. Once added, the menu item reads **Google account**; its pop-up shows when the sign-in was last renewed, with **Sign in again** and **Remove**. Snip and Snip Dev keep separate accounts, and the folder is excluded from Time Machine.

**Access → Sign in another browser** mints a one-time link for a browser that has no passkey yet; see [Signing another browser in](deploy.md#signing-another-browser-in). The Cloud library window is passkeys-only for every install, including older ones that still allow GitHub on the sign-in page. [Cloud mode](deploy.md) explains what moves, the Cloudflare approvals, turning it off and the command-line path.

## Release app and updates

Downloaded Snip Dev builds (nightly and beta) contain their own web app, capture engine, Node.js and Chromium. A nightly checks for newer **nightlies** at most once every six hours, including after sleep, and **Check for updates** in the Snip and menu-bar menus offers the download; you install it by hand. Betas do not check.

Your library and credentials stay outside the app. On first launch, choose an existing Snip project folder or create a new library in Snip's Application Support directory. Stop and drain any separate development server and capture agent before using an existing library; never run them concurrently against the same library. The chosen project folder remains the data location even though release code runs from the app: keep its configuration, `.snip` storage identity record and `web/.wrangler/state`. Imported database, file and OAuth-storage identities stay attached to that library across releases. If its folder moves, **Retry setup** offers to locate it again. Upgrades apply local D1 migrations before serving the app. The latest three successful pre-upgrade database backups are kept under the library's `backups/`; failed-upgrade backups remain for manual recovery. An upgrade failure stops startup and shows the backup location. A bounded private cache restores your reference route and selection after a graceful restart.

**Snip is not signed or notarized by Apple.** Stable releases are source releases: build Snip.app yourself with `npm run setup` and move to each new `vX.Y.Z` release with `npm run update` (see [Updating](../README.md#updating)). Snip Dev betas and nightlies are ad-hoc signed and replaced by hand. Publishing does not happen on a merge. See [the release guide](../desktop/RELEASING.md).
