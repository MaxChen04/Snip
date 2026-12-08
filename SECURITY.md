# Security

## Reporting a vulnerability

Please don't open a public issue. Report it privately through [GitHub's vulnerability reporting](https://github.com/MaxChen04/Snip/security/advisories/new). Include what you found, how to reproduce it and what an attacker could do with it. You'll get a reply within a week.

The same contact and policy are published in machine-readable form at [https://usesnip.dev/.well-known/security.txt](https://usesnip.dev/.well-known/security.txt).

## Supported versions

Only the latest commit on `main` and the latest release get fixes. Snip runs from your checkout by default, so update it with `npm run update`. In cloud mode that command also applies the remote migrations and redeploys the Worker.

## How Snip is meant to run

Knowing the trust model helps tell a bug from a configuration choice:

- **Local by default.** Snip.app runs the gallery and the API on your Mac, and D1, R2 and KV are files in the library folder. Nothing is uploaded unless you turn on cloud mode.
- **`DEV_LOGIN` is for localhost only.** It skips sign-in when the request is to `localhost` or `127.0.0.1`. Never set it on a deployed Worker.
- **Cloud mode is optional and yours.** A hosted Snip lives in your own Cloudflare account. The owner signs in with a passkey registered from a single-use owner link, or at `/sign-in` with a passkey already on the device. This version has one owner and passkeys are the only way in: setup never configures GitHub, and there is no allowlist to maintain. An install that already had `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` and `ALLOWED_GITHUB_LOGINS` configured keeps working, and only the logins on its allowlist get in.
- **Sessions and revocation.** Sessions are signed cookies that last 30 days. **Sign out all devices** bumps a per-install session epoch, which invalidates every browser session and the app's session at their next request. Passkeys stay registered, and agents connected over MCP keep their own tokens until those expire. Removing a single passkey is a separate action on `/passkeys`.
- **The capture agent runs on your machine.** It refuses private-network URLs unless you set `ALLOW_PRIVATE_URLS=true` in `capture/.env`. A script, frame or image a page loads from a private address, or from a name your network blocks (0.0.0.0), is refused and left out of the page; only the page itself at such an address fails the capture.
- **Your Google sign-in stays on this Mac.** The Google account (account menu) keeps only google.com's cookies and localStorage, in a mode-600 file in the app's data folder, outside the library. It is never uploaded, exported, copied to the cloud library or readable through the Worker or MCP, and it is used only while the library is local: in cloud mode the capture agent is not given it, because any signed-in device could queue a capture. Only the capture agent reads it, for a capture the owner marked **Use my Google account**; MCP cannot start such a capture. Snip never sees, types or stores your password: you type it into Google's own page in your own Chrome, driven over a private pipe rather than a debugging port. Snip's own Chrome profile for the account is kept beside the file (mode 700, same folder, same rules), so Chrome can fill the sign-in page when you sign in again; if you let Chrome save the password there, Chrome keeps it encrypted as it does in your everyday Chrome, and Snip never reads it. Only the visible sign-in window opens that profile, and Chrome itself is never signed in there. Every 6 hours while the app runs in local mode, the capture browser replays the saved copy on myaccount.google.com and saves it back only when that page loads signed in. A first sign-in that doesn't finish deletes the profile; Remove deletes the file and the profile.
- **MCP clients** sign in with the owner's passkey and then approve access through a consent screen; locally there is no sign-in, only the consent screen. Their tokens last 7 days. File URLs they receive are signed and expire after 24 hours.
- **Captured HTML** is served with a sandboxing CSP and no scripts.
