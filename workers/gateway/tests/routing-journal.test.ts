import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Layer, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import type { Route } from "pool-routing";
import { test } from "vitest";

import {
  journalExclusions,
  unresolvedSlots,
} from "../src/proxy/account-audit.ts";
import { RoutingError, routerWithStore } from "../src/routing/router.ts";
import type { Principal, Request } from "../src/routing/router.ts";
import { holdsOn } from "../src/routing/store.ts";
import { replayStore } from "./routing-shadow.ts";

const now = Date.parse("2026-03-08T13:30:00Z");
const route = (account: string): Route => ({
  provider: "lab",
  model: "version",
  account,
  aliases: [],
  restriction: null,
  connected: true,
  healthy: true,
  observedAt: now,
  maxStreams: 4,
  billing: "quota",
  windows: [
    {
      bucket: `bucket-${account}`,
      unit: "requests",
      kind: "quota",
      shared: false,
      observedAt: now,
      resetAt: now + 60_000,
      periodMs: 60_000,
      limit: 100,
      remaining: 100,
    },
  ],
});
const who: Principal = {
  caller: "caller",
  credential: "credential",
  team: "team",
  admin: false,
  maxConcurrent: 8,
  expiresAt: now + 600_000,
  entitlements: [],
};
const request: Request = {
  principal: who,
  verify: Effect.succeed(who),
  provider: "lab",
  model: "version",
  estimate: { requests: 1 },
};
const open = () => Effect.void;
const slots = [
  { provider: "lab", account: "one" },
  { provider: "other", account: "one" },
  { provider: "lab", account: "two" },
];
const environment = Layer.merge(
  TestClock.layer(),
  sqlLayer().pipe(Layer.provide(testLayer()))
);

test("an unresolved account excludes it on every configured provider and ignores unknown accounts", () => {
  assert.deepEqual(unresolvedSlots(["one", "ghost"], slots), [
    { provider: "lab", account: "one" },
    { provider: "other", account: "one" },
  ]);
  assert.deepEqual(unresolvedSlots([], slots), []);
});

test("a draining vault sees each live hold until it settles and no new hold starts on the slot", async () => {
  // Stands in for the journal's unresolved accounts. The SQL read itself
  // is proven by tests/routing-journal-live.ts on PostgreSQL.
  const journal = new Set<string>();
  const listed = [route("one")];
  const options = {
    key: Redacted.make(randomUUID()),
    pool: "test",
    generation: 1,
    check: Effect.void,
    maxWaitMs: 1000,
    maxQueue: 4,
    pinMs: 300_000,
    maxAgeMs: 60_000,
    inventory: Effect.sync(() => listed),
    grantExclusions: Effect.sync(() => unresolvedSlots([...journal], slots)),
  };
  const db = replayStore(options);
  const router = routerWithStore(options, db);
  const one = { provider: "lab", account: "one" };
  const count = db.current.pipe(Effect.map((state) => holdsOn(state, 1, one)));
  await Effect.runPromise(
    Effect.gen(function* drain() {
      yield* TestClock.setTime(now);
      const live = yield* router.admit(request, open);
      yield* router.checkDispatch(live, who, "version");
      const waiting = yield* router.admit({ ...request, sessionId: "s" }, open);
      assert.deepEqual([live.account, waiting.account], ["one", "one"]);
      listed.push(route("two"));
      journal.add("one");
      assert.equal(yield* count, 2);
      const send = yield* Effect.flip(
        router.checkDispatch(waiting, who, "version")
      );
      assert.equal(send.reason, "capacity");
      for (let i = 0; i < 3; i += 1) {
        const next = yield* router.admit(request, open);
        assert.equal(next.account, "two");
        yield* router.finish(next, { kind: "never_dispatched" });
      }
      assert.equal(yield* count, 2);
      yield* router.finish(live, { kind: "completed" });
      yield* router.finish(waiting, { kind: "never_dispatched" });
      assert.equal(yield* count, 0);
      journal.delete("one");
      // Only "one" remains listed, so admission proves the slot is back.
      listed.pop();
      const after = yield* router.admit(request, open);
      yield* router.checkDispatch(after, who, "version");
      assert.equal(after.account, "one");
    }).pipe(Effect.provide(environment))
  );
});

test("holds are counted only from state the caller's generation owns", async () => {
  const options = {
    key: Redacted.make(randomUUID()),
    pool: "test",
    generation: 1,
    check: Effect.void,
    maxWaitMs: 1000,
    maxQueue: 4,
    pinMs: 300_000,
    maxAgeMs: 60_000,
    inventory: Effect.succeed([route("one")]),
  };
  const db = replayStore(options);
  const router = routerWithStore(options, db);
  const one = { provider: "lab", account: "one" };
  await Effect.runPromise(
    Effect.gen(function* replace() {
      yield* TestClock.setTime(now);
      yield* router.admit(request, open);
      const state = yield* db.current;
      assert.equal(holdsOn(state, 1, one), 1);
      assert.equal(holdsOn(state, 1, { provider: "other", account: "one" }), 0);
      const stale = holdsOn(state, 2, one);
      assert.ok(stale instanceof RoutingError);
      assert.equal(stale.reason, "unavailable");
      // After the replacement recovers, the interrupted hold is no longer live.
      yield* routerWithStore({ ...options, generation: 2 }, db).recover;
      assert.equal(holdsOn(yield* db.current, 2, one), 0);
    }).pipe(Effect.provide(environment))
  );
});

test("a journal feed built for another pool or generation closes admission instead of excluding nothing", async () => {
  const options = {
    key: Redacted.make(randomUUID()),
    pool: "test",
    generation: 2,
    check: Effect.void,
    maxWaitMs: 1000,
    maxQueue: 4,
    pinMs: 300_000,
    maxAgeMs: 60_000,
    inventory: Effect.succeed([route("one")]),
  };
  await Effect.runPromise(
    Effect.gen(function* mismatch() {
      yield* TestClock.setTime(now);
      for (const token of [
        { pool: "elsewhere", owner: "owner", generation: 2 },
        { pool: "test", owner: "owner", generation: 1 },
      ]) {
        const feed = {
          ...options,
          grantExclusions: journalExclusions(token, slots, options),
        };
        const router = routerWithStore(feed, replayStore(feed));
        const refused = yield* Effect.flip(router.admit(request, open));
        assert.equal(refused.reason, "unavailable");
      }
    }).pipe(Effect.provide(environment))
  );
});
