// Readiness authorizes nothing, so it may look at the lease without a lock.
// Every read and write of the directory keeps the fence.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { test } from "vitest";

import { store } from "../src/store.ts";
import type { Policy } from "../src/trust.ts";
import { postgres } from "./postgres.ts";

const policy: Policy = {
  issuer: "https://example.org",
  clientId: "client",
  deviceEndpoint: "https://example.org/device",
  tokenEndpoint: "https://example.org/token",
  jwksUri: "https://example.org/jwks",
  verificationOrigin: "https://example.org",
  acr: "test",
  teams: [{ group: "group-a", team: "team-a" }],
  admins: [],
  toolsOnly: [],
  entitlements: [],
  maxConcurrent: 1,
  staticPerMinute: 10,
};

test("readiness looks, and the directory keeps its fence", async () => {
  const passed: string[] = [];
  let held = true;
  const directory = store(
    policy,
    Effect.sync(() => {
      passed.push("fence");
    }),
    Effect.suspend(() => {
      passed.push("look");
      return held ? Effect.void : Effect.fail("lost");
    })
  );
  await Effect.runPromise(
    Effect.gen(function* use() {
      yield* directory.initialize;
      assert.ok(passed.length > 0);
      assert.ok(!passed.includes("look"));
      passed.length = 0;
      assert.equal(yield* directory.ready, true);
      assert.deepEqual(passed, ["look"]);
      held = false;
      assert.equal(yield* directory.ready, false);
      passed.length = 0;
      assert.equal(yield* directory.transact(() => "read", "read"), "read");
      assert.ok(passed.length > 0);
      assert.ok(!passed.includes("look"));
    }).pipe(Effect.provide(postgres))
  );
});
