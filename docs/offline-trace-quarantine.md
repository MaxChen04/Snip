# Offline trace-quarantine runbook

Snip sets `X_LOCAL_OBSERVABILITY=false` by default in its local server entry points (`desktop/local-server.cjs`, `desktop/dev-server.cjs`, `desktop/provision/library.cjs`, `scripts/dev.mjs`, and `web/vite.config.ts` for serve/preview). That stops Miniflare from creating or appending to Wrangler's local observability trace store.

**Setting the flag does not remove existing trace files.** Snip never deletes `<dataRoot>/web/.wrangler/state/v3/observability` automatically at startup or during runtime because separate profiles, CLI tools, provisioning commands, and transfers can share a state tree, and string path checks cannot guard against symlinks, junctions, path swaps, or open SQLite writers.

Use this runbook only when a human explicitly authorizes manual offline recovery of an existing local trace store.

## Safety rules

- Run this procedure **offline only**, after every process that can touch the library has stopped.
- Never automate removal on Windows or follow junctions/reparse points.
- Never run a recursive delete against `<dataRoot>/web/.wrangler/state/v3/observability` directly during recovery; quarantine it with an atomic same-volume move first.
- Never fall back to copy-and-delete when moving the directory.
- Never sweep `backups/`, transfer staging folders, `v3/d1`, `v3/r2`, or `v3/kv`.
- Moving a directory to quarantine on the same volume does **not** free disk space. Treat disposal as a separate step requiring separate approval after relaunch verification.

## 1. Identify the app, channel, library, and identity

Do not guess a path. Confirm all of the following before touching anything:

1. **App and channel:** Note whether the library belongs to source-backed `Snip.app`, packaged `Snip Dev.app` (nightly or beta), or a standalone source checkout (`npm run dev`). Keep Snip and Snip Dev separate.
2. **Actual library root (`<dataRoot>`):** Confirm whether the app uses an external project folder or a bundled library inside its Application Support profile (`~/Library/Application Support/snip-desktop/` or `~/Library/Application Support/Snip Dev/`).
3. **Storage identity:** Record the D1 database ID, R2 bucket name, and KV namespace ID from `<dataRoot>/.snip/storage-identities.json` (or `web/wrangler.local.jsonc` / `web/wrangler.jsonc` if the app has not snapshotted identities yet).

## 2. Finish work and stop every writer

1. Wait for active captures to finish.
2. Quit the app gracefully (never Force Quit an in-flight capture).
3. Stop any separate `npm run dev`, `npm run preview`, `vite`, capture agent, or `desktop/provision/cli.cjs` process that may access `<dataRoot>`.
4. Confirm there are no pending cloud transfers or swap directories under `<dataRoot>/.snip/`. Do not disturb an interrupted transfer; finish or resolve it first.
5. Check for open file handles inside the state tree:

   ```bash
   TARGET="<dataRoot>/web/.wrangler/state/v3/observability"
   if [ -e "$TARGET" ] || [ -L "$TARGET" ]; then
     lsof +D "$TARGET"
   fi
   ```

   If `lsof` reports any process, or if exclusivity is uncertain, **stop**. Do not proceed until every writer is confirmed gone.

## 3. Back up before updating or quarantining

Follow the update and migration discipline in `AGENTS.md`:

- Back up the app profile, the **complete** library directory (`<dataRoot>`), and the matching app bundle (if you are also updating the app). Note that Snip's automatic pre-migration backups copy **only D1** (`v3/d1`), not R2, KV, credentials, or the full library.
- Preserve credentials (`web/.dev.vars`, `capture/.env`) and storage identities (`.snip/storage-identities.json`).
- Keep backup directories separate from the quarantine directory.
- Remember that any pending database migrations must run as part of updating the app (see `AGENTS.md` and `desktop/RELEASING.md`).

## 4. Verify the canonical path and contents

Every component of the path must be a real directory (no symlinks, Finder aliases, junctions, or reparse points), unambiguously owned by this library, and on the same filesystem mount as the planned quarantine folder.

On macOS:

```bash
DATA_ROOT="/absolute/path/to/library"
REL="web/.wrangler/state/v3/observability"
TARGET="$DATA_ROOT/$REL"

# Missing target is a no-op.
if [ ! -e "$TARGET" ] && [ ! -L "$TARGET" ]; then
  echo "No observability store at $TARGET; nothing to do."
  exit 0
fi

# Verify every component from DATA_ROOT down to TARGET is a real directory, not a symlink.
CUR="$DATA_ROOT"
test -d "$CUR" && test ! -L "$CUR" || { echo "REFUSE: root is not a real directory"; exit 1; }
for PART in web .wrangler state v3 observability; do
  CUR="$CUR/$PART"
  test -d "$CUR" && test ! -L "$CUR" || { echo "REFUSE: $CUR is missing or not a real directory"; exit 1; }
done

# Verify canonical path matches exactly.
CANON_ROOT="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$DATA_ROOT")"
CANON_TARGET="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$TARGET")"
test "$CANON_TARGET" = "$CANON_ROOT/$REL" || { echo "REFUSE: canonical path mismatch ($CANON_TARGET)"; exit 1; }

# Inspect contents to confirm this is Wrangler's local trace store before moving.
ls -la "$CANON_TARGET"
du -sh "$CANON_TARGET"
```

**Refuse and stop** if:

- The root is ambiguous or does not match the recorded library.
- Any path component is a symlink, Finder alias, junction, or reparse point.
- The contents do not look like Wrangler's local observability trace store.
- You are unsure whether another profile, checkout, or tool still shares this state tree.

On Windows, stop here and inspect manually without automated removal.

## 5. Quarantine atomically on the same volume

Choose a unique private quarantine directory **outside** both `<dataRoot>/web/.wrangler/state` and any backup directory, on the **same volume/mount** as `$CANON_TARGET`.

```bash
QUARANTINE_PARENT="/absolute/path/on-same-volume/snip-quarantine"
mkdir -p "$QUARANTINE_PARENT"
chmod 700 "$QUARANTINE_PARENT"

# Verify same device ID so rename(2) is atomic and never falls back to copy+delete.
SRC_DEV="$(stat -f '%d' "$CANON_TARGET")"
DST_DEV="$(stat -f '%d' "$QUARANTINE_PARENT")"
test "$SRC_DEV" = "$DST_DEV" || { echo "REFUSE: different volumes ($SRC_DEV vs $DST_DEV)"; exit 1; }

DEST="$QUARANTINE_PARENT/observability-$(date +%Y%m%dT%H%M%S)-$$"
test ! -e "$DEST" && test ! -L "$DEST" || { echo "REFUSE: destination already exists"; exit 1; }

# Single atomic rename on the same volume (no cp, no rm fallback).
mv -n "$CANON_TARGET" "$DEST"
```

Verify the move succeeded:

- If `mv` fails because of busy files, permissions, or any unexpected error, **stop**. Leave both locations intact and re-inspect offline.
- Never fall back to copying and deleting.
- If the process crashes or is interrupted, check both paths offline before taking another action.
- Never merge a quarantined folder into, or overwrite, a newly created `observability` directory.

## 6. Relaunch and verify

1. Relaunch the matching app or local server (without `X_LOCAL_OBSERVABILITY=true`). If you are also updating, follow `AGENTS.md` so pending migrations run and verify the new app bundle identity.
2. Confirm:
   - Startup succeeds cleanly.
   - Pre-existing library counts (references, pages, collections, assets) match your pre-change notes.
   - R2 images, recordings/range playback, HTML snapshots, and MCP access work.
   - Credentials and storage identities are unchanged.
   - No new `<dataRoot>/web/.wrangler/state/v3/observability` directory is created after serving requests, running a local capture, and restarting.

### Offline rollback (only if needed)

If verification fails and you need to restore the quarantined trace store:

1. Quit the app and confirm no writers hold the state tree.
2. Confirm `<dataRoot>/web/.wrangler/state/v3/observability` does **not** exist. Never merge or overwrite a recreated store.
3. Verify the same-device check again, then atomically move `$DEST` back to `$CANON_TARGET` with `mv -n`.

## 7. Separate disposal approval

Quarantining isolates the old store but does not reclaim space on the same volume. Only **after** relaunch verification succeeds and the owner explicitly approves permanent disposal:

1. Re-verify `$DEST` is the exact private quarantine directory created in step 5, not a symlink, and outside `<dataRoot>` and backups.
2. Record its allocated size (`du -sh "$DEST"`) and logical byte count.
3. Remove only that single quarantine directory, then measure available disk space separately.

## Temporary diagnostics

To re-enable Wrangler's local trace collector temporarily for debugging, start the process with `X_LOCAL_OBSERVABILITY=true` (prefer an isolated disposable library so your main library does not accumulate trace data). Unsetting `X_LOCAL_OBSERVABILITY` or setting it to `"false"` disables collection again. Invalid values (such as `""`, `"0"`, or `"yes"`) are rejected by Wrangler's boolean environment parser.

Note that `X_LOCAL_OBSERVABILITY=false` disables only Wrangler's/Miniflare's local observability trace collector. Inspector ports remain disabled via `dev.inspector: false` and `inspectorPort: false` in desktop servers. Wrangler may still run its proxy runtime, Local Explorer (`X_LOCAL_EXPLORER`), Durable Object inspection, and registry sockets.
