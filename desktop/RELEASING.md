# Publishing Snip for macOS

Snip ships only for Apple Silicon on macOS 14 or later. Stable Snip is built on
each Mac from source: `npm run setup` builds and installs Snip.app with the
local `build.mjs` launcher, and `npm run update` moves the checkout to the next
release and rebuilds it. `release.mjs` creates an independent bundle containing
the web app, capture engine, Node 24 and Chromium; it is used for Snip Dev
nightlies. Stable builds use the golden icon in `assets/Snip.icns`; Snip Dev
uses the blueprint icon in `assets/Snip-dev.icns`.

## Stable and Snip Dev in one repository

`main` is the integration branch. A stable release is a `vX.Y.Z` tag on `main`
plus release notes; there is no long-lived `dev` branch and no binary.

1. Set `desktop/package.json` and the root entry in `desktop/package-lock.json`
   to `X.Y.Z`, and add `docs/releases/X.Y.Z.md`. Merge the reviewed changes.
2. Tag the merge commit on `main` with `vX.Y.Z` and push the tag.
3. **Draft source release** runs on the tag (or manually for an existing tag).
   It checks that the tag is on `main` and matches the manifest, runs the test
   suites, builds Snip.app once the way `npm run setup` does, and creates a
   **draft** release whose notes are `docs/releases/X.Y.Z.md`. It needs no Apple
   secrets.
4. Review the draft and publish it.

Source installs follow the newest `vX.Y.Z` tag. The in-app check (**Check for
updates…**) and `npm run update` only move forwards: a checkout that is already
newer than the newest release, such as one that tracked `main` before releases,
stays where it is and says so, so it never loses a migration. `npm run update --
--main` switches a checkout to following `main`, and `--stable` switches back.
A fresh `npm run setup` on a clone of `main` starts on the newest release that
includes `npm run setup`, and on `main` otherwise.

Snip Dev is a separate app, not a renamed stable installation:

| | Snip | Snip Dev |
| --- | --- | --- |
| App / icon | `Snip.app` / gold | `Snip Dev.app` / blue blueprint |
| Bundle ID | `dev.snip.desktop` | `dev.snip.desktop.nightly` |
| Update source | Published stable `vX.Y.Z` release | Published `nightly-v0.0.N` prerelease |
| Default port | 5173 | 5273 |
| Library | Existing stable library | `~/Library/Application Support/Snip Dev/library` |

Snip Dev has its own Electron profile, cookies, settings, logs and update cache.
It creates a fresh local library, with new credentials, on first launch and
does not import or follow a stable library pointer. It retains that library
across updates. Source builds of Snip keep their current library behavior.
Cloud settings start empty too; only explicitly connect a separate test deployment.

The **Snip Dev nightly** workflow runs from `main` daily at **10:23 UTC** (02:23
Pacific in winter, 03:23 in summer), or manually on `main`. Tests, capture smoke
checks and bundle verification must pass before publishing. GitHub schedules
may be delayed and only run after the workflow is on the default branch.
Each run uses version `0.0.<workflow run number>` and an immutable
`nightly-v0.0.N` tag, with `Snip-Dev-0.0.N-darwin-arm64.zip`. Nightlies are
prereleases and never become GitHub's latest stable release. Do not reset this
workflow's run-number sequence or overwrite existing nightly tags/assets. If a
run already created a draft before failing publication, dispatch a fresh run;
the old draft is not offered to clients.

### Installing a nightly

Nightlies are ad-hoc signed and installed by hand. Snip Dev checks for newer nightlies
on launch (after a short delay) and at most every six hours, and offers a download.
Download and unzip, quit Snip Dev, and replace **Snip Dev.app** in Applications.
The library stays outside the app. macOS may require allowing the download
in **System Settings → Privacy & Security**. Do not replace **Snip.app**.

### Local development

```sh
npm ci
npm run app:dev:build   # build/install a repo-backed Snip Dev.app with test data
npm run app:dev         # hot reload, same isolated library
```

Quit the installed Snip Dev before starting hot reload; they deliberately share
the Snip Dev profile and single-instance lock. The source launcher has no native
binary updater; rebuild it or manually install a standalone nightly. Stable and
Dev can run alongside each other. `SNIP_DESKTOP_PROFILE` and `SNIP_DESKTOP_PORT`
remain explicit overrides for disposable acceptance tests, not channel switches.

For a self-contained local nightly, supply an official verified Node 24 ARM64
distribution as described below and run:

```sh
SNIP_NIGHTLY_BUILD=1 SNIP_NODE_DISTRIBUTION=/absolute/path/to/node-v24.x.y-darwin-arm64 node desktop/release.mjs --nightly
node desktop/scripts/release-smoke.cjs 'desktop/dist/Snip Dev-darwin-arm64/Snip Dev.app'
```

`node desktop/release.mjs` with neither flag builds a stable acceptance fixture that must not be published.

### Versioned manual-install betas

The **Publish manual-install macOS beta** workflow can
publish an explicitly approved version from `main`. Set the desktop manifest and
lockfile to `X.Y.Z`, add `docs/releases/X.Y.Z.md`, merge and validate the changes,
then dispatch the workflow on `main` with that exact version. It runs the test
suites, builds a fresh bundle, verifies its version and capture/library persistence,
and publishes `beta-vX.Y.Z` as a prerelease, never GitHub's latest stable release.
The assets are `Snip-Dev-X.Y.Z-darwin-arm64.zip` and its SHA-256 checksum.

This uses `node desktop/release.mjs --beta`: the actual app version
comes from the manifest, while the app name, bundle ID and test-library isolation
remain Snip Dev's. It is ad-hoc signed, not Developer ID signed or notarized.
Install it manually alongside Snip; it uses the existing Snip Dev library if
one exists. Update checks are disabled for this beta so
its version cannot mix with the independent `0.0.N` nightly sequence. Future beta
updates are manual too. Stable source releases and nightly behavior are
unchanged. Never relabel a nightly archive or publish a stable smoke fixture.

## No Apple signing

Snip does not use Apple Developer ID signing, notarization or native in-app installation. Stable releases are source
releases: people build Snip.app on their own Mac (`npm run setup`) and update it from source (`npm run update`).
Nightly and beta Snip Dev downloads are ad-hoc signed and installed by hand.

For a local standalone test, obtain an official Node 24 macOS arm64 distribution from nodejs.org and verify its archive against that version's `SHASUMS256.txt`. Include `bin/node` and the original `LICENSE`; Homebrew binaries with external dynamic libraries are rejected.

```sh
npm ci
npm ci --prefix desktop
SNIP_NODE_DISTRIBUTION=/absolute/path/to/node-v24.x.y-darwin-arm64 node desktop/release.mjs
node desktop/scripts/release-smoke.cjs
```

This stable fixture is ad-hoc signed, has no update checks and must not be published. Allow several GiB of free build space for staging and caches.

## Libraries and migrations

An imported project folder remains the library location: retain its config and `web/.wrangler/state`, or move the folder and locate it again. Never run another local server/capture agent against it concurrently. Successful pre-upgrade backups retain the latest three; incomplete recovery backups are not automatically removed. Migrations are additive, and neither `npm run update` nor replacing an app downgrades a database schema.

Imported D1, R2 and KV storage identities are retained in the library's `.snip/storage-identities.json`, including local preview identities. Projects with remote storage bindings are rejected: release imports support local libraries only. Known `ALLOWED_GITHUB_LOGINS`, `PUBLIC_URL` and `DEV_LOGIN` settings are retained too, with `.dev.vars` taking precedence. Keep `.snip` with the library's configuration and data when moving it.
