import assert from "node:assert/strict";

import { Effect, Layer, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import type { Route } from "pool-routing";
import { test } from "vitest";

import { routerWithStore } from "../src/routing/router.ts";
import type { Principal } from "../src/routing/router.ts";
import { replayStore } from "./routing-shadow.ts";

const now = 100_000;
const scope = {
  organization: "org",
  workspace: "space",
  project: "project",
  product: "service",
  group: "group",
  expiresAt: now + 100,
};
const model = { provider: "lab", model: "v1" };
const route: Route = {
  ...model,
  account: "a",
  aliases: [],
  restriction: scope,
  connected: true,
  healthy: true,
  observedAt: now,
  maxStreams: 2,
  billing: "quota",
  windows: [],
};
const grant = { ...scope, provider: model.provider, expiresAt: now + 200 };
const principal: Principal = {
  caller: "operator",
  credential: "session",
  team: "team",
  admin: true,
  maxConcurrent: 2,
  expiresAt: now + 300,
  entitlements: [grant],
};
const environment = Layer.merge(
  TestClock.layer(),
  sqlLayer().pipe(Layer.provide(testLayer()))
);

const read = async (
  routes: readonly Route[],
  user = principal,
  at = now,
  disabled = false
) =>
  await Effect.runPromise(
    Effect.gen(function* collect() {
      yield* TestClock.setTime(at);
      let reads = 0;
      const options = {
        key: Redacted.make("synthetic"),
        pool: "test",
        generation: 1,
        check: Effect.void,
        maxWaitMs: 1000,
        maxQueue: 2,
        pinMs: 300_000,
        maxAgeMs: 60_000,
        inventory: Effect.sync(() => {
          reads += 1;
          return routes;
        }),
      };
      const db = replayStore(options);
      if (disabled) {
        yield* db.update((state) =>
          Effect.succeed([
            { ...state, exclusions: [model] },
            undefined,
          ] as const)
        );
      }
      const result = yield* routerWithStore(options, db).catalog(user);
      assert.equal(reads, 1);
      return result;
    }).pipe(Effect.provide(environment))
  );

test("a route can expire before its grant while an administrator report is pending", async () => {
  const report = await read([route], principal, scope.expiresAt - 1, true);
  assert.deepEqual(report, {
    revision: 1,
    models: [{ ...model, enabled: false }],
    validUntil: scope.expiresAt,
  });
  const expired = await read([route], principal, scope.expiresAt);
  assert.deepEqual(expired.models, []);
  assert.equal(expired.validUntil, principal.expiresAt);
});

test("all matching live grants and the principal bound the catalog", async () => {
  const short = { ...grant, expiresAt: now + 20 };
  const reports = await Promise.all([
    read([route], { ...principal, entitlements: [grant, short] }),
    read([route], { ...principal, entitlements: [short, grant] }),
  ]);
  for (const report of reports) {
    assert.equal(report.validUntil, short.expiresAt);
  }
  const user = { ...principal, expiresAt: now + 10 };
  const limited = await read([route], user);
  assert.equal(limited.validUntil, user.expiresAt);
});

test("deduplicating a visible model keeps the earliest restricted slot deadline", async () => {
  const open = { ...route, account: "b", restriction: null };
  const early = {
    ...route,
    account: "c",
    restriction: { ...scope, expiresAt: now + 30 },
  };
  const reports = await Promise.all([
    read([open, route, early]),
    read([early, route, open]),
  ]);
  for (const report of reports) {
    assert.deepEqual(report.models, [{ ...model, enabled: true }]);
    assert.equal(report.validUntil, early.restriction.expiresAt);
  }
});

test("hidden routes and unrelated or expired grants do not shorten a report", async () => {
  const early = { ...scope, expiresAt: now + 1 };
  const inaccessible = {
    ...route,
    model: "other",
    restriction: { ...early, group: "different" },
  };
  const invalid = { ...route, provider: "invalid", restriction: early };
  const report = await read([route, inaccessible, invalid, invalid], {
    ...principal,
    entitlements: [
      grant,
      { ...grant, provider: invalid.provider },
      { ...grant, expiresAt: now },
      { ...grant, group: "unrelated", expiresAt: now + 1 },
    ],
  });
  assert.deepEqual(report.models, [{ ...model, enabled: true }]);
  assert.equal(report.validUntil, scope.expiresAt);
  const open = await read([{ ...route, restriction: null }]);
  assert.equal(open.validUntil, principal.expiresAt);
});
