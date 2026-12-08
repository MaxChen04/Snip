import { test } from "node:test"
import assert from "node:assert/strict"
import { assertPublicUrl, isPrivateHostLiteral, isPrivateIp, PrivateAddressError } from "../src/network-guard"
import { diagnoseCaptureError } from "../../web/shared/capture-errors"

test("private, loopback and link-local addresses are recognised", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1"])
    assert.equal(isPrivateIp(ip), true, ip)
  for (const ip of ["8.8.8.8", "172.32.0.1", "1.1.1.1", "2606:4700::1111", "192.169.0.1"]) assert.equal(isPrivateIp(ip), false, ip)
  for (const host of ["localhost", "app.localhost", "printer.local", "router", "[::1]", "metadata.google.internal"]) assert.equal(isPrivateHostLiteral(host), true, host)
  for (const host of ["example.com", "linear.app", "8.8.8.8"]) assert.equal(isPrivateHostLiteral(host), false, host)
})

test("private start URLs fail in plain words unless allowed", async () => {
  delete process.env.ALLOW_PRIVATE_URLS
  await assert.rejects(assertPublicUrl("http://127.0.0.1:3000/"), PrivateAddressError)
  await assert.rejects(assertPublicUrl("http://localhost:5173/"), (error: Error) => {
    assert.equal(error.message, "localhost is on a private network, and Snip captures only public websites")
    assert.doesNotMatch(error.message, /[A-Z]{2,}_[A-Z]|\.env/, "no setting names")
    assert.equal(diagnoseCaptureError(error.message)?.fix, "Check the address, then add the site again.")
    return true
  })
  process.env.ALLOW_PRIVATE_URLS = "true"
  try {
    await assertPublicUrl("http://127.0.0.1:3000/")
  } finally {
    delete process.env.ALLOW_PRIVATE_URLS
  }
})

import { publicAddress } from "../src/network-guard"

test("DNS failures fail closed and mixed or expanded private addresses are refused", async () => {
  for (const ip of ["0:0:0:0:0:0:0:1", "0:0:0:0:0:ffff:7f00:1", "64:ff9b::7f00:1", "2002:7f00:1::", "2001::7f00:1"]) assert.equal(isPrivateIp(ip), true, ip)
  assert.equal(isPrivateHostLiteral("localhost."), true)
  await assert.rejects(publicAddress("example.com", async () => [{address:"1.1.1.1",family:4},{address:"127.0.0.1",family:4}]), PrivateAddressError)
  await assert.rejects(publicAddress("example.com", async () => { throw new Error("DNS unavailable") }), /DNS unavailable/)
  await assert.rejects(publicAddress("example.com", async () => []), /No addresses/)
  let lookups = 0
  const lookup = async () => [{address: ++lookups === 1 ? "1.1.1.1" : "127.0.0.1", family:4}]
  assert.equal(await publicAddress("example.com", lookup), "1.1.1.1")
  await assert.rejects(publicAddress("example.com", lookup), PrivateAddressError)
})

test("a name a DNS filter sinkholes reads as blocked by the network, not as a private address", async () => {
  for (const answers of [[{address:"0.0.0.0",family:4}], [{address:"::",family:6}], [{address:"0.0.0.0",family:4},{address:"0:0::0",family:6}]]) {
    const error = await publicAddress("www.googletagmanager.com", async () => answers).catch(e => e)
    assert.ok(error instanceof PrivateAddressError)
    assert.equal(error.blocked, true)
    assert.equal(error.message, "Your network blocks www.googletagmanager.com")
    assert.equal(diagnoseCaptureError(error.message)?.fix, "Allow the site in your ad blocker or DNS filter, then retry.")
  }
  const mixed = await publicAddress("example.com", async () => [{address:"0.0.0.0",family:4},{address:"10.0.0.2",family:4}]).catch(e => e)
  assert.equal(mixed.blocked, false, "one private answer is a private address")
})
