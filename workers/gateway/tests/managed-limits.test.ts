import assert from "node:assert/strict";

import { test } from "vitest";

import { accessLimits, peerPolicy } from "../src/managed/access-limits.ts";

const peer = peerPolicy({});
const one = peer("192.0.2.1", undefined);
const two = peer("192.0.2.2", undefined);

test("peers share a mapped address and only the trusted hop supplies a client", () => {
  assert.deepEqual(peer("::ffff:192.0.2.1", "192.0.2.2"), one);
  const trusted = peerPolicy({ GATEWAY_MANAGED_TRUSTED_HOP: "192.0.2.1" });
  assert.deepEqual(trusted("::ffff:192.0.2.1", "192.0.2.3, 192.0.2.2"), two);
  assert.deepEqual(trusted("192.0.2.1", "invalid"), one);
  assert.deepEqual(
    peer("2001:db8::1", undefined),
    peer("2001:db8::2", undefined)
  );
  const hosts = peerPolicy({
    GATEWAY_MANAGED_HOST_IPV6_RANGE: "2001:db8::/48",
  });
  assert.notDeepEqual(
    hosts("2001:db8::1", undefined),
    hosts("2001:db8::2", undefined)
  );
  const limits = accessLimits(() => 0);
  for (let i = 1; i <= 11; i += 1) {
    const addr = hosts(`2001:db8::${i}`, undefined);
    assert.equal(limits.allow(addr, "/access/v1/admin/start"), i <= 10);
  }
  assert.ok(
    limits.allow(hosts("2001:db8:1::1", undefined), "/access/v1/admin/start")
  );
});

test("the device poll budget lasts three minutes at five-second intervals", () => {
  let now = 0;
  const limits = accessLimits(() => now);
  for (let i = 0; i < 36; i += 1) {
    assert.ok(limits.allow(one, "/access/v1/device/poll"));
    now += 5000;
  }
  for (let i = 0; i < 4; i += 1) {
    assert.equal(limits.allow(one, "/access/v1/device/start"), i < 3);
  }
  assert.ok(limits.allow(two, "/access/v1/device/start"));
  now += 10_000;
  assert.ok(limits.allow(one, "/access/v1/device/start"));
});

test("refused answers hold the shared bearer bucket for one minute only", () => {
  let now = 0;
  const limits = accessLimits(() => now);
  for (let i = 0; i < 10; i += 1) {
    assert.ok(limits.allow(one, "/access/v1/keys/list"));
    limits.denied(one);
  }
  assert.ok(!limits.allow(one, "/pool/v1/sign-in/status"));
  assert.ok(limits.allow(two, "/pool/v1/sign-in/status"));
  assert.ok(limits.allow(one, "/access/v1/device/start"));
  now = 60_000;
  assert.ok(limits.allow(one, "/pool/v1/sign-in/status"));
});

test("the 32 slots are shared, four per peer, even when the rate table turns over", () => {
  const limits = accessLimits();
  const releases = Array.from({ length: 32 }, () => limits.acquire(one)).filter(
    (value) => value !== undefined
  );
  assert.equal(releases.length, 4);
  for (let i = 0; i < 10_010; i += 1) {
    limits.allow(
      { key: String(i), range: undefined },
      "/access/v1/device/start"
    );
  }
  assert.equal(limits.size, 10_000);
  assert.equal(limits.acquire(one), undefined);
  for (let i = 0; i < 28; i += 1) {
    assert.ok(limits.acquire({ key: String(i), range: undefined }));
  }
  assert.equal(limits.acquire(two), undefined);
  for (const release of releases) {
    release();
  }
  assert.ok(limits.acquire(two));
});
