// Builds an ad-hoc signed Snip.app: --nightly or --beta publishes a manual-install Snip Dev build; neither is a local smoke test.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { packager } from '@electron/packager'
import { APP_FILES, REPOSITORY, RUNTIME_SHARED_FILES, adHocSign, packagerDefaults, releaseOptions, subprocessEnvironment, repairAndValidateRuntime } from './release-contract.mjs'
import channels from './channels.cjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.dirname(here)
const args = process.argv.slice(2)
let prepareStageDir = null
let fromStageDir = null
let noArchive = false
const remainingArgs = []
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--prepare-stage' || args[i] === '--from-stage') {
    const flag = args[i]
    const value = args[++i]
    if (!value || !path.isAbsolute(value)) throw new Error(`${flag} requires an absolute directory path.`)
    if (flag === '--prepare-stage') prepareStageDir = value
    else fromStageDir = value
  } else if (args[i] === '--no-archive') {
    noArchive = true
  } else {
    remainingArgs.push(args[i])
  }
}
if (prepareStageDir && fromStageDir) throw new Error('Pass either --prepare-stage or --from-stage, not both.')
if (prepareStageDir && (remainingArgs.length || noArchive)) throw new Error('--prepare-stage does not accept channel or archive flags.')
const manifest = JSON.parse(fs.readFileSync(path.join(here, 'package.json')))
const { beta, channel, version } = prepareStageDir ? { beta: false, channel: 'stable', version: manifest.version } : releaseOptions(remainingArgs, manifest.version, process.env)
const nightly = channel === 'nightly'
const identity = channels.channelConfig(channel)
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Build requires native Apple Silicon macOS.')
const run = (command, argv, options = {}) => execFileSync(command, argv, { stdio: 'inherit', ...options })
// ONNXRUNTIME_NODE_INSTALL=skip: the CPU binding ships in the package; never fetch extra (CUDA) binaries.
const buildEnv = { ...subprocessEnvironment(process.env), CLOUDFLARE_CF_FETCH_ENABLED: 'false', ONNXRUNTIME_NODE_INSTALL: 'skip' }
const capture = (command, argv) => execFileSync(command, argv, { encoding: 'utf8' }).trim()
const copy = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true }) }
const cloneDir = (from, to) => {
  try {
    run('cp', ['-cR', from, to])
  } catch {
    fs.rmSync(to, { recursive: true, force: true })
    copy(from, to)
  }
}
const validateNodeDistribution = () => {
  const nodeDistribution = process.env.SNIP_NODE_DISTRIBUTION
  if (!nodeDistribution || !path.isAbsolute(nodeDistribution)) throw new Error('Set SNIP_NODE_DISTRIBUTION to an official Node.js 24 macOS arm64 distribution directory containing bin/node and LICENSE.')
  const node = path.join(nodeDistribution, 'bin/node')
  const license = path.join(nodeDistribution, 'LICENSE')
  if (!fs.existsSync(node) || !fs.existsSync(license)) throw new Error('Node distribution must contain bin/node and LICENSE.')
  if (capture(node, ['-p', 'process.platform + ":" + process.arch + ":" + process.versions.node.split(".")[0]']) !== 'darwin:arm64:24') throw new Error('Node distribution must be macOS arm64 Node 24.')
  const minimumOS = capture('otool', ['-l', node]).match(/\bminos\s+(\d+)\.(\d+)/)
  if (!minimumOS || Number(minimumOS[1]) > 14 || (Number(minimumOS[1]) === 14 && Number(minimumOS[2]) > 0)) throw new Error('Node distribution must support macOS 14.0.')
  const libraries = capture('otool', ['-L', node]).split('\n').slice(1).map(line => line.trim().split(' ')[0])
  if (libraries.some(lib => !lib.startsWith('/usr/lib/') && !lib.startsWith('/System/Library/'))) throw new Error('Node binary has non-system dynamic library dependencies and is not portable.')
  return { node, license }
}
const prepareStage = (target, { node, license }) => {
  fs.mkdirSync(target, { recursive: true })
  if (fs.readdirSync(target).length) throw new Error(`Stage directory must be empty: ${target}`)
  for (const file of ['package.json', 'package-lock.json', 'web/package.json', 'capture/package.json', 'web/wrangler.jsonc', 'web/index.html', 'web/vite.config.ts', 'web/vite.cloud-library.config.ts', 'web/cloud-library.html', 'web/local-config.mjs', 'web/tsconfig.json', 'web/tsconfig.app.json', 'web/tsconfig.worker.json', 'web/components.json']) copy(path.join(root, file), path.join(target, file))
  for (const dir of ['web/src', 'web/shared', 'web/worker', 'web/public', 'web/migrations', 'capture/src']) copy(path.join(root, dir), path.join(target, dir))
  // Install only from the lockfile into fresh staging; never copy checkout dependencies.
  run('npm', ['ci'], { cwd: target, env: { ...buildEnv, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1' } })
  // onnxruntime-node ships every platform's binaries (~570 MB); Snip.app runs only on macOS arm64.
  const ortBin = path.join(target, 'node_modules/onnxruntime-node/bin')
  for (const napi of fs.existsSync(ortBin) ? fs.readdirSync(ortBin) : []) {
    for (const platform of fs.readdirSync(path.join(ortBin, napi))) {
      for (const arch of platform === 'darwin' ? fs.readdirSync(path.join(ortBin, napi, platform)) : ['']) {
        if (platform !== 'darwin' || arch !== 'arm64') fs.rmSync(path.join(ortBin, napi, platform, arch), { recursive: true, force: true })
      }
    }
    if (!fs.existsSync(path.join(ortBin, napi, 'darwin/arm64/onnxruntime_binding.node'))) throw new Error(`onnxruntime-node lost its darwin/arm64 binding in ${napi}`)
  }
  run('npm', ['run', 'build', '-w', 'web'], { cwd: target, env: { ...buildEnv, WRANGLER_WRITE_LOGS: 'false', WRANGLER_SEND_METRICS: 'false' } })
  const browsers = path.join(target, 'browsers')
  run('node', [path.join(target, 'node_modules/playwright/cli.js'), 'install', '--only-shell', 'chromium'], { cwd: target, env: { ...buildEnv, PLAYWRIGHT_BROWSERS_PATH: browsers } })
  // Installer bookkeeping contains staging paths and is unnecessary at runtime.
  fs.rmSync(path.join(browsers, '.links'), { recursive: true, force: true })
  const generatedConfig = path.join(target, 'web/dist/snip/wrangler.json')
  const config = JSON.parse(fs.readFileSync(generatedConfig, 'utf8'))
  delete config.configPath
  delete config.userConfigPath
  fs.writeFileSync(generatedConfig, JSON.stringify(config))
  fs.rmSync(path.join(target, 'web/.wrangler'), { recursive: true, force: true })
  for (const dir of ['web/src', 'web/worker']) fs.rmSync(path.join(target, dir), { recursive: true, force: true })
  const sharedDir = path.join(target, 'web/shared')
  for (const entry of fs.readdirSync(sharedDir)) {
    if (!RUNTIME_SHARED_FILES.includes(entry)) fs.rmSync(path.join(sharedDir, entry), { recursive: true, force: true })
  }
  for (const file of RUNTIME_SHARED_FILES) {
    if (!fs.existsSync(path.join(sharedDir, file))) throw new Error(`Missing required runtime shared file: web/shared/${file}`)
  }
  fs.mkdirSync(path.join(target, 'node/bin'), { recursive: true })
  copy(node, path.join(target, 'node/bin/node'))
  copy(license, path.join(target, 'node/LICENSE'))
}
if (prepareStageDir) {
  prepareStage(prepareStageDir, validateNodeDistribution())
  console.log(`Prepared standalone runtime stage: ${prepareStageDir}`)
  process.exit(0)
}
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'snip-release-'))
const stage = path.join(work, 'runtime')
const app = path.join(work, 'app')
const out = path.join(here, 'dist')
try {
  if (fromStageDir) {
    if (!fs.existsSync(path.join(fromStageDir, 'web/dist-cloud-library'))) throw new Error(`Prepared stage is missing web/dist-cloud-library: ${fromStageDir}`)
    cloneDir(fromStageDir, stage)
  } else {
    prepareStage(stage, validateNodeDistribution())
  }
  fs.mkdirSync(app)
  for (const file of APP_FILES) copy(path.join(here, file), path.join(app, file))
  // Preserve stable's package identity: Electron uses it to locate existing
  // profile data before main.cjs runs. Only Dev gets a new productName.
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ ...manifest, version, ...(nightly ? { productName: identity.name } : {}) }) + '\n')
  // The Cloud library window is a static Vite bundle built from the staged source, not from
  // the checkout; it must exist next to main.cjs so it loads with no local Worker.
  copy(path.join(stage, 'web/dist-cloud-library'), path.join(app, 'cloud-library'))
  fs.rmSync(path.join(stage, 'web/dist-cloud-library'), { recursive: true, force: true })
  fs.writeFileSync(path.join(app, 'release.json'), JSON.stringify({ channel, repository: REPOSITORY, ...(beta ? { manualOnly: true } : {}) }) + '\n')
  const [result] = await packager({
    ...packagerDefaults({ desktopDir: here, identity }),
    dir: app,
    appVersion: version,
    buildVersion: version,
    out,
    extraResource: stage,
    // Packager's copy resolves symlinks to staging paths. Rewrite them before signing.
    afterCopyExtraResources: [({ buildPath }) => repairAndValidateRuntime(stage, path.join(buildPath, `${identity.name}.app/Contents/Resources/runtime`))],
  })
  const built = path.join(result, `${identity.name}.app`)
  adHocSign(built, run)
  run('codesign', ['--verify', '--deep', '--strict', built])
  if (nightly) {
    if (noArchive) {
      console.log(`Ad-hoc signed ${beta ? 'beta' : 'nightly'} (archive skipped): ${built}`)
    } else {
      const archive = path.join(out, `${identity.name.replaceAll(' ', '-')}-${version}-darwin-arm64.zip`)
      fs.rmSync(archive, { force: true })
      run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', built, archive])
      console.log(`Ad-hoc signed ${beta ? 'beta' : 'nightly'} (manual installation only): ${archive}`)
    }
  } else console.log(`Standalone smoke-test app: ${built} (updates disabled; do not publish)`)
} finally { fs.rmSync(work, { recursive: true, force: true }) }
