import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { test } from "vitest";

import { managedDoor } from "../src/managed/door.ts";
import { startup } from "../src/managed/transport.ts";
import { settings } from "../src/settings.ts";
import { managedPool, poolReadings, TeamPool } from "../src/team-pool.ts";
import { cap } from "./cap-door-fixture.ts";

const managed = {
  GATEWAY_MODE: "managed",
  GATEWAY_MANAGED_SOCKET: "/run/example/worker.sock",
  GATEWAY_MANAGED_LOCAL_UID: "120",
  GATEWAY_MANAGED_PEER_UID: "121",
  GATEWAY_MANAGED_PEER_GID: "122",
};

const host = {
  uid: () => 120,
  effectiveUid: () => 120,
  gid: () => 122,
  check: () => true,
};

test("only managed mode probes peer support and selects the team page", () => {
  const unsupported = {
    ...host,
    check: () => {
      throw new Error("unsupported");
    },
  };
  assert.deepEqual(startup({}, unsupported), { page: "personal" });
  assert.deepEqual(startup({ GATEWAY_MODE: "personal" }, unsupported), {
    page: "personal",
  });
  assert.throws(() => startup({ GATEWAY_MODE: "team" }, host));
  assert.throws(() => startup(managed, unsupported), /unsupported/u);
  assert.equal(startup(managed, host).page, "team");
  for (const key of ["uid", "effectiveUid", "gid"]) {
    assert.throws(() => startup(managed, { ...host, [key]: () => 456 }));
  }
});

test("managed mode refuses missing or malformed IDs and socket paths", () => {
  for (const key of Object.keys(managed)) {
    const values =
      key === "GATEWAY_MANAGED_SOCKET"
        ? [
            "relative",
            "/one/../two",
            "/",
            "/a/",
            "/a\0b",
            `/${"a".repeat(107)}`,
          ]
        : ["0", "001", "1.5", "1e3", "4294967295", "-1", " 1", "1 "];
    for (const value of [undefined, "", ...values]) {
      assert.throws(() => startup({ ...managed, [key]: value }, host));
    }
  }
  assert.throws(() =>
    startup({ ...managed, GATEWAY_MANAGED_PEER_UID: "120" }, host)
  );
});

test("managed mode refuses team inputs, proxy destinations and invalid peer policy", () => {
  for (const change of [
    { POOL_NAME: "" },
    { POOL_SIZE: "1" },
    { ACCESS_PORT: "3000" },
    { GATEWAY_INSTANCES: "not JSON" },
    { GATEWAY_INSTANCES: '{"main":{}}' },
    { GATEWAY_MANAGED_TRUSTED_HOP: "unknown" },
    { GATEWAY_MANAGED_HOST_IPV6_RANGE: "::/129" },
  ]) {
    assert.throws(() => startup({ ...managed, ...change }, host));
  }
});

test("an old reading never recovers by itself during a minute without a worker", () => {
  const readings = poolReadings();
  const down = { configured: true, ready: false };
  assert.deepEqual(readings.at(0n), down);
  readings.update(0n, { protocol: 1, ready: true });
  assert.deepEqual(readings.at(10_000_000_000n), {
    configured: true,
    ready: true,
  });
  for (const at of [10_000_000_001n, 52_000_000_000n, 60_000_000_000n]) {
    assert.deepEqual(readings.at(at), down);
  }
  readings.update(60_000_000_001n, { protocol: 1, ready: true });
  assert.deepEqual(readings.at(60_000_000_002n), {
    configured: true,
    ready: true,
  });
});

test("the status poll rejects mismatched and late responses, retaining only closed reasons", async () => {
  let calls = 0;
  const worker = testLayer({
    intercept: ({ functionId, payload }) => {
      assert.equal(functionId, "pools::status");
      assert.deepEqual(payload, {});
      calls += 1;
      if (calls === 2) {
        return Effect.never;
      }
      if (calls === 3) {
        return Effect.succeed({ protocol: 2, ready: true });
      }
      if (calls === 4) {
        return Effect.succeed({
          protocol: 1,
          ready: false,
          reason: "draining",
        });
      }
      if (calls === 5) {
        return Effect.succeed({ protocol: 1, ready: true, people: 1 });
      }
      return Effect.succeed({ protocol: 1, ready: true });
    },
  });
  const down = { configured: true, ready: false };
  const up = { configured: true, ready: true };
  await Effect.runPromise(
    Effect.gen(function* poll() {
      const pool = yield* TeamPool;
      yield* TestClock.adjust(0);
      assert.deepEqual(yield* pool.current, up);
      yield* TestClock.adjust(4999);
      assert.equal(calls, 1);
      yield* TestClock.adjust(2001);
      assert.deepEqual(yield* pool.current, down);
      yield* TestClock.adjust(3000);
      assert.deepEqual(yield* pool.current, down);
      yield* TestClock.adjust(5000);
      assert.deepEqual(yield* pool.current, { ...down, reason: "draining" });
      yield* TestClock.adjust(5000);
      assert.deepEqual(yield* pool.current, down);
      yield* TestClock.adjust(5000);
      assert.deepEqual(yield* pool.current, up);
    }).pipe(
      Effect.provide(
        managedPool.pipe(
          Layer.provide(worker),
          Layer.provideMerge(TestClock.layer())
        )
      )
    )
  );
});

test.each([
  { caps: [cap] },
  {
    instances: [
      {
        name: "test",
        url: "https://example.com",
        managementKey: "secret://TEST",
      },
    ],
  },
])(
  "managed startup rejects personal caps and destinations before listening",
  async (change) => {
    const config = startup(managed, host);
    assert.ok(config.page === "team");
    const layer = managedDoor(config).pipe(
      Layer.provide(
        settings.of(
          Schema.decodeUnknownSync(settings.schema)({ ...change, listen: "" })
        )
      ),
      Layer.provide(managedPool),
      Layer.provide(testLayer())
    );
    await assert.rejects(
      Effect.runPromise(Effect.scoped(Layer.build(layer))),
      /refuses caps and proxy instances/u
    );
  }
);
