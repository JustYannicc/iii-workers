import assert from "node:assert/strict";

import { Effect, Layer, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import type { Route } from "pool-routing";
import { test } from "vitest";

import { routerWithStore } from "../src/routing/router.ts";
import type { Principal, Request } from "../src/routing/router.ts";
import { meter } from "./routing-meter.ts";
import { replayStore } from "./routing-shadow.ts";

const now = Date.parse("2026-03-08T13:30:00Z");
const target = { provider: "lab", model: "version" };
const quota: Route = {
  ...target,
  account: "subscription",
  aliases: ["latest"],
  restriction: null,
  connected: true,
  healthy: true,
  observedAt: now,
  maxStreams: 2,
  billing: "quota",
  windows: [
    {
      bucket: "quota",
      unit: "requests",
      kind: "quota",
      shared: true,
      observedAt: now,
      resetAt: now + 60_000,
      periodMs: 60_000,
      limit: 10,
      remaining: 10,
    },
  ],
};
const paid = meter(quota, "paid", now);
const free = { provider: target.provider, model: "other" };
const separate = [paid, { ...quota, ...free }];
const who: Principal = {
  caller: "caller",
  credential: "credential",
  team: "team",
  admin: false,
  maxConcurrent: 1,
  expiresAt: now + 3000,
  entitlements: [],
};
const request: Request = {
  ...target,
  principal: who,
  verify: Effect.succeed(who),
  sessionId: "session",
  estimate: { requests: 1, tokens: 5, micros: 10 },
};
const optIn = { ...request, metered: true };
const environment = Layer.merge(
  TestClock.layer(),
  sqlLayer().pipe(Layer.provide(testLayer()))
);

const fixture = (initial: readonly Route[]) => {
  let routes = initial;
  let checks = 0;
  let dispatches = 0;
  const blocked: Route[] = [];
  const options = {
    key: Redacted.make("synthetic"),
    pool: "test",
    generation: 1,
    check: Effect.void,
    maxWaitMs: 1000,
    maxQueue: 2,
    pinMs: 300_000,
    maxAgeMs: 60_000,
    inventory: Effect.sync(() => routes),
    grantExclusions: Effect.sync(() => {
      checks += 1;
      return blocked;
    }),
  };
  const db = replayStore(options);
  const router = routerWithStore(options, db);
  const dispatch = () =>
    Effect.sync(() => {
      dispatches += 1;
    });
  const snapshot = db.current.pipe(
    Effect.map((state) => ({
      state: structuredClone(state),
      checks,
      dispatches,
    }))
  );
  const refused = (input: Request) =>
    Effect.gen(function* refuse() {
      const before = yield* snapshot;
      const failure = yield* Effect.flip(router.admit(input, dispatch));
      assert.equal(failure.reason, "model_unavailable");
      assert.deepEqual(yield* snapshot, before);
    });
  return {
    router,
    snapshot,
    blocked,
    dispatch,
    refused,
    inventory: (next: readonly Route[]) => {
      routes = next;
    },
  };
};

test("default discovery and explicit paid tickets keep their serialized form", async () => {
  const { router, dispatch } = fixture(separate);
  await Effect.runPromise(
    Effect.gen(function* discover() {
      yield* TestClock.setTime(now);
      assert.equal(
        JSON.stringify(yield* router.discover(who)),
        '[{"model":"version","provider":"lab"},{"model":"other","provider":"lab"}]'
      );
      const ticket = yield* router.admit(optIn, dispatch);
      assert.equal(
        JSON.stringify(ticket),
        `{"provider":"lab","model":"version","account":"paid","id":"${ticket.id}","attempt":1,"peakStreams":1}`
      );
      yield* router.checkDispatch(ticket, who, target.model);
      yield* router.finish(ticket, { kind: "completed" });
    }).pipe(Effect.provide(environment))
  );
});

test("a paid model is unavailable before caller capacity or an incompatible budget", async () => {
  const { router, dispatch, refused, inventory } = fixture([paid]);
  await Effect.runPromise(
    Effect.gen(function* busy() {
      yield* TestClock.setTime(now);
      const ticket = yield* router.admit(optIn, dispatch);
      assert.equal(
        (yield* Effect.flip(router.admit(optIn, dispatch))).reason,
        "capacity"
      );
      yield* refused(request);
      yield* router.finish(ticket, { kind: "completed" });
      const view = yield* router.quotaView([paid]);
      assert.equal(view.enabled.length, 1);
      assert.ok(view.snapshot.charges.length);
      const replacement = meter(quota, "replacement", now);
      assert.equal(
        (yield* Effect.flip(router.quotaView([replacement]))).reason,
        "unavailable"
      );
      inventory([replacement]);
      assert.equal(
        (yield* Effect.flip(router.admit(optIn, dispatch))).reason,
        "capacity"
      );
      yield* refused({ ...request, metered: false });
    }).pipe(Effect.provide(environment))
  );
});

test("a paid model is unavailable before a blocked slot leaves no choices", async () => {
  const { router, blocked, dispatch, refused } = fixture(separate);
  blocked.push(paid);
  await Effect.runPromise(
    Effect.gen(function* blockedSlot() {
      yield* TestClock.setTime(now);
      assert.deepEqual(yield* router.discover(who, "quota"), [free]);
      assert.equal(
        (yield* Effect.flip(router.admit(optIn, dispatch))).reason,
        "capacity"
      );
      yield* refused({ ...request, metered: false });
    }).pipe(Effect.provide(environment))
  );
});

test("a retry with only the previous account left cannot switch to metered billing", async () => {
  const { router, inventory, dispatch, snapshot } = fixture([quota]);
  await Effect.runPromise(
    Effect.gen(function* retry() {
      yield* TestClock.setTime(now);
      const ticket = yield* router.admit(request, dispatch);
      inventory([meter(quota, quota.account, now)]);
      let settled: Effect.Success<typeof snapshot> | undefined;
      const failure = yield* Effect.flip(
        router.retry(
          ticket,
          { kind: "rejected", retryAfterSeconds: 5 },
          request,
          dispatch,
          Effect.void,
          Effect.gen(function* recordSettlement() {
            settled = yield* snapshot;
          })
        )
      );
      assert.equal(failure.reason, "model_unavailable");
      assert.deepEqual(yield* snapshot, settled);
      assert.deepEqual((yield* router.snapshot).streams, [
        {
          provider: target.provider,
          account: quota.account,
          retryAt: now + 5000,
          count: 0,
        },
      ]);
    }).pipe(Effect.provide(environment))
  );
});

test("mixed billing uses only entitled quota slots for discovery, admission and dispatch", async () => {
  const { router, blocked, inventory, dispatch, refused } = fixture([
    paid,
    quota,
  ]);
  await Effect.runPromise(
    Effect.gen(function* mixed() {
      yield* TestClock.setTime(now);
      assert.deepEqual(yield* router.discover(who), []);
      yield* refused(optIn);
      const admin = { ...who, admin: true };
      const report = yield* router.catalog(admin);
      assert.deepEqual(report.models, [{ ...target, enabled: true }]);
      assert.equal(
        yield* router.setEnabled(Effect.succeed(admin), {
          ...target,
          enabled: true,
          revision: report.revision,
        }),
        report.revision
      );
      assert.deepEqual(yield* router.discover(who, "quota"), [target]);
      const ticket = yield* router.admit(request, dispatch);
      assert.equal(ticket.account, quota.account);
      yield* router.checkDispatch(ticket, who, target.model);
      yield* router.finish(ticket, { kind: "completed" });
      inventory([
        paid,
        {
          ...quota,
          windows: quota.windows.map((w) => ({ ...w, remaining: 0 })),
        },
      ]);
      assert.deepEqual(yield* router.discover(who, "quota"), [target]);
      assert.equal(
        (yield* Effect.flip(router.admit(request, dispatch))).reason,
        "capacity"
      );
      inventory([quota, paid]);
      blocked.push(quota);
      assert.equal(
        (yield* Effect.flip(router.admit(request, dispatch))).reason,
        "capacity"
      );
      inventory([
        {
          ...quota,
          restriction: {
            organization: "org",
            workspace: "space",
            project: "p",
            product: "service",
            group: "g",
            expiresAt: now + 1000,
          },
        },
        paid,
      ]);
      assert.deepEqual(yield* router.discover(who, "quota"), []);
      yield* refused(request);
    }).pipe(Effect.provide(environment))
  );
});

test("quota lookup requires the exact spelling and never disambiguates providers or versions", async () => {
  const { router, inventory, refused } = fixture([
    { ...paid, aliases: ["paid-only"] },
    quota,
  ]);
  await Effect.runPromise(
    Effect.gen(function* aliases() {
      yield* TestClock.setTime(now);
      assert.deepEqual(
        yield* router.resolveAuthorized(who, "latest", "quota"),
        target
      );
      yield* refused({ ...request, model: "paid-only" });
      for (const other of [
        { ...paid, provider: "other" },
        { ...paid, model: "other" },
      ]) {
        inventory([quota, { ...other, aliases: ["latest"] }]);
        const result = yield* Effect.flip(
          router.resolveAuthorized(who, "latest", "quota")
        );
        assert.equal(result.reason, "model_unavailable");
        yield* refused({ ...request, provider: undefined, model: "latest" });
      }
    }).pipe(Effect.provide(environment))
  );
});
