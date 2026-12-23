import { chromium, type Browser } from "playwright"
import { resolveCaptureBrowser, type CaptureBrowserPolicy } from "../src/browser"

export type TestBrowserArm = {
  label: string
  policy: CaptureBrowserPolicy
  launch: (extraArgs?: string[]) => Promise<Browser>
}

/**
 * Resolve one explicit test capture browser arm from env (CHROMIUM_PATH wins over SNIP_CAPTURE_BROWSER).
 * Uses purpose: "test" so Linux CI and local runs can exercise managed full Chromium explicitly.
 */
export function resolveTestBrowser(env: NodeJS.ProcessEnv = process.env, extraArgs: string[] = []): CaptureBrowserPolicy {
  return resolveCaptureBrowser({ env, purpose: "test", extraArgs })
}

/**
 * Launch the test browser using the resolved policy.
 */
export async function launchTestBrowser(env: NodeJS.ProcessEnv = process.env, extraArgs: string[] = []): Promise<{ browser: Browser; policy: CaptureBrowserPolicy }> {
  const policy = resolveTestBrowser(env, extraArgs)
  const browser = await chromium.launch(policy.launchOptions)
  return { browser, policy }
}

/**
 * Arms for focused security/geometry browser tests:
 * - When CHROMIUM_PATH or SNIP_CAPTURE_BROWSER is explicitly set, run only that arm.
 * - When neither is set (e.g. CI capture-browser), run both managed shell and managed full chromium.
 */
export function testBrowserArms(env: NodeJS.ProcessEnv = process.env): TestBrowserArm[] {
  const hasPath = Boolean(env.CHROMIUM_PATH && env.CHROMIUM_PATH.trim())
  const hasSelector = Boolean(env.SNIP_CAPTURE_BROWSER && env.SNIP_CAPTURE_BROWSER !== "")
  if (hasPath || hasSelector) {
    const policy = resolveTestBrowser(env)
    return [{
      label: policy.kind,
      policy,
      launch: (extraArgs = []) => chromium.launch(resolveTestBrowser(env, extraArgs).launchOptions),
    }]
  }
  return (["shell", "chromium"] as const).map((selector) => {
    const armEnv = { ...env, SNIP_CAPTURE_BROWSER: selector }
    const policy = resolveTestBrowser(armEnv)
    return {
      label: selector,
      policy,
      launch: (extraArgs = []) => chromium.launch(resolveTestBrowser(armEnv, extraArgs).launchOptions),
    }
  })
}
