import fs from 'node:fs'
import path from 'node:path'
import channels from './channels.cjs'
import updates from './updates.cjs'

export const REPOSITORY = updates.REPOSITORY
export const APP_FILES = Object.freeze(['package.json', 'main.cjs', 'channels.cjs', 'local-server.cjs', 'storage-identity.cjs', 'runtime-layout.cjs', 'updates.cjs', 'source-updates.cjs', 'node-runtime.cjs', 'rotating-log.cjs', 'service.cjs', 'quit.cjs', 'dialogs.cjs', 'prompt-window.cjs', 'prompt.html', 'preload-prompt.cjs', 'preload.cjs', 'preload-cloud-library.cjs', 'loading.html', 'cloud-unreachable.html', 'cloud-state.cjs', 'cloud-engine.cjs', 'cloud-session.cjs', 'cloud-confirm.cjs', 'cloud-link.cjs', 'models.cjs', 'config.cjs', 'window-origin.cjs', 'window-chrome.cjs', 'cloud-library-assets.cjs', 'accounts.cjs', 'provision'])
// The only web/shared/ files imported at runtime by capture/src/ or desktop/provision/.
export const RUNTIME_SHARED_FILES = Object.freeze(['style-parts.ts', 'capture-protocol.ts', 'capture-protocol.json', 'types.ts'])
export const PACKAGE_PLATFORM = 'darwin'
export const PACKAGE_ARCH = 'arm64'
export const APP_CATEGORY = 'public.app-category.developer-tools'
export const MIN_MACOS_VERSION = '14.0'
export const stableVersion = value => updates.parseVersion(value) !== null
export function packagerDefaults({ desktopDir, identity }) {
  return {
    name: identity.name,
    electronVersion: JSON.parse(fs.readFileSync(path.join(desktopDir, 'node_modules/electron/package.json'), 'utf8')).version,
    download: { checksums: JSON.parse(fs.readFileSync(path.join(desktopDir, 'node_modules/electron/checksums.json'), 'utf8')) },
    platform: PACKAGE_PLATFORM,
    arch: PACKAGE_ARCH,
    // The native Node child must be able to read local-server.cjs directly.
    asar: false,
    overwrite: true,
    icon: path.join(desktopDir, 'assets', identity.icon),
    appBundleId: identity.bundleId,
    appCategoryType: APP_CATEGORY,
    extendInfo: { LSMinimumSystemVersion: MIN_MACOS_VERSION },
    prune: false,
  }
}
export const adHocSignArgs = bundlePath => ['--force', '--deep', '--sign', '-', bundlePath]
export const adHocSign = (bundlePath, run) => run('codesign', adHocSignArgs(bundlePath))
export function releaseOptions(args, manifestVersion, env = {}) {
  const nightly = args.includes('--nightly'), beta = args.includes('--beta')
  if (args.some(arg => !['--nightly', '--beta'].includes(arg)) || (beta && nightly)) {
    throw new Error('Pass --nightly or --beta, or neither for a local smoke-test app.')
  }
  if (!stableVersion(manifestVersion)) throw new Error('Desktop version must be a stable X.Y.Z version.')
  return { beta, channel: nightly || beta ? 'nightly' : 'stable', version: nightly ? channels.nightlyVersion(env.SNIP_NIGHTLY_BUILD) : manifestVersion }
}
export function subprocessEnvironment(env) {
  // Build tools only need a small operational environment, never credentials or the GitHub token.
  return Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'CI', 'LANG', 'LC_ALL', 'SYSTEMROOT'].filter(key => env[key] !== undefined).map(key => [key, env[key]]))
}
// A token only lifts the shared runners' anonymous rate limit; visibility is still read from the response.
export async function requirePublicRepository(fetcher = fetch, { token = process.env.GITHUB_TOKEN, attempts = 3, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const headers = { accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(token ? { authorization: `Bearer ${token}` } : {}) }
  let response
  for (let attempt = 1; ; attempt++) {
    try { response = await fetcher(`https://api.github.com/repos/${REPOSITORY}`, { headers, signal: AbortSignal.timeout(15000), redirect: 'error' }) }
    catch { response = null }
    const transient = !response || response.status === 403 || response.status === 429 || response.status >= 500
    if (!transient || attempt >= attempts) break
    await wait(2000 * attempt)
  }
  if (!response) throw new Error('Cannot verify that MaxChen04/Snip is public; the nightly is blocked because Snip Dev checks its public GitHub releases for updates.')
  if (!response.ok) throw new Error('MaxChen04/Snip is not publicly accessible or GitHub could not verify it; the nightly is blocked because Snip Dev checks its public GitHub releases for updates.')
  const data = await response.json()
  if (data.private !== false || data.full_name?.toLowerCase() !== REPOSITORY.toLowerCase()) throw new Error('The nightly requires the MaxChen04/Snip GitHub repository to be public: Snip Dev checks its releases without signing in.')
}
const inside = (root, target) => { const rel = path.relative(root, target); return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel)) }
export function repairAndValidateRuntime(stage, destination) {
  const links = []
  const walk = dir => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const name = path.join(dir, entry.name)
    if (['.env', '.dev.vars', '.wrangler', 'repo.json'].includes(entry.name)) throw new Error(`Forbidden runtime entry: ${name}`)
    if (entry.isDirectory()) walk(name)
    else if (entry.isSymbolicLink()) {
      const link = fs.readlinkSync(name)
      if (path.isAbsolute(link)) {
        if (!inside(stage, link)) throw new Error(`External symbolic link in runtime: ${name}`)
        fs.unlinkSync(name)
        fs.symlinkSync(path.relative(dir, path.join(destination, path.relative(stage, link))), name)
      }
      links.push(name)
    }
  } }
  walk(destination)
  for (const link of links) {
    let target
    try { target = fs.realpathSync(link) } catch { throw new Error(`Broken runtime symlink: ${link}`) }
    if (!inside(fs.realpathSync(destination), target)) throw new Error(`External symbolic link in runtime: ${link}`)
  }
}
