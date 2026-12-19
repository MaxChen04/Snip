import { test } from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { AGENT_OLDER_MESSAGE, CAPTURE_PROTOCOL, CAPTURE_PROTOCOL_HEADER, CLOUD_OLDER_MESSAGE, MISMATCH_MESSAGE } from "../shared/capture-protocol"
import * as agent from "../../capture/src/api"

// The agent, the doctor and the provisioning engine ship without web/shared, so each keeps its own copy of the protocol number and the
// agent of its messages. These tests keep every copy equal to web/shared/capture-protocol.ts, which the Worker and the app read.

test("the capture agent speaks, and words its refusals in, what the Worker and the app do", () => {
  assert.equal(agent.CAPTURE_PROTOCOL, CAPTURE_PROTOCOL)
  assert.equal(agent.CAPTURE_PROTOCOL_HEADER, CAPTURE_PROTOCOL_HEADER)
  assert.equal(agent.AGENT_OLDER_MESSAGE, AGENT_OLDER_MESSAGE)
  assert.equal(agent.CLOUD_OLDER_MESSAGE, CLOUD_OLDER_MESSAGE)
  assert.equal(agent.MISMATCH_MESSAGE, MISMATCH_MESSAGE)
})

test("the doctor and the provisioning engine send the protocol the Worker expects", async () => {
  const doctor = await readFile(new URL("../../scripts/doctor.mjs", import.meta.url), "utf8")
  const sent = [...doctor.matchAll(/["']x-snip-capture-protocol["']\s*:\s*["'](\d+)["']/g)].map((m) => m[1])
  assert.ok(sent.length > 0, "scripts/doctor.mjs sends the header")
  for (const protocol of sent) assert.equal(protocol, String(CAPTURE_PROTOCOL), "scripts/doctor.mjs")

  const sharedJson = JSON.parse(await readFile(new URL("../shared/capture-protocol.json", import.meta.url), "utf8"))
  assert.equal(sharedJson.CAPTURE_PROTOCOL, CAPTURE_PROTOCOL)
  assert.equal(sharedJson.CAPTURE_PROTOCOL_HEADER, CAPTURE_PROTOCOL_HEADER)

  const setup = await readFile(new URL("../../desktop/provision/setup.cjs", import.meta.url), "utf8")
  assert.match(setup, /captureProtocol\(ctx\.root\)/)
  assert.match(setup, /\[protocol\.CAPTURE_PROTOCOL_HEADER\]:\s*String\(protocol\.CAPTURE_PROTOCOL\)/)
})

test("the agent keeps assets within the caps the Worker enforces, and strips SVG to what the Worker accepts", async () => {
  const { ASSET_LIMITS } = await import("../shared/types")
  const { UNSAFE_SVG, unsafeSvg } = await import("../worker/assets")
  const collector = await import("../../capture/src/assets")
  assert.deepEqual(collector.ASSET_LIMITS, ASSET_LIMITS)
  assert.equal(collector.UNSAFE_SVG.source, UNSAFE_SVG.source)
  assert.equal(collector.UNSAFE_SVG.flags, UNSAFE_SVG.flags)
  assert.equal(collector.unsafeSvg.toString(), unsafeSvg.toString())
})
