import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Layer, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import type { Route } from "pool-routing";
import { test } from "vitest";

import { holdsOn } from "../src/routing/drain.ts";
import { routerWithStore } from "../src/routing/router.ts";
import type { Principal, Request } from "../src/routing/router.ts";
import { anyProvider, blocks } from "../src/routing/types.ts";
import { replayStore } from "./routing-shadow.ts";

const now = Date.parse("2026-03-08T13:30:00Z");
const route = (account: string, provider = "lab"): Route => ({
  provider,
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
const environment = Layer.merge(
  TestClock.layer(),
  sqlLayer().pipe(Layer.provide(testLayer()))
);

test("an exclusion for any provider blocks the account everywhere, a specific one only there", () => {
  const lab = { provider: "lab", account: "one" };
  const other = { provider: "other", account: "one" };
  const any = { provider: anyProvider, account: "one" };
  assert.deepEqual(
    [
      blocks(any, lab),
      blocks(any, other),
      blocks(lab, lab),
      blocks(lab, other),
    ],
    [true, true, true, false]
  );
  assert.equal(blocks(any, { provider: "lab", account: "two" }), false);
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
    grantExclusions: Effect.sync(() =>
      [...journal].map((account) => ({ provider: anyProvider, account }))
    ),
  };
  const db = replayStore(options);
  const router = routerWithStore(options, db);
  const count = db.current.pipe(
    Effect.flatMap((state) => holdsOn(state, 1, "one"))
  );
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

test("holds are counted per account, only from state the caller's generation owns", async () => {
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
  await Effect.runPromise(
    Effect.gen(function* replace() {
      yield* TestClock.setTime(now);
      yield* router.admit(request, open);
      const state = yield* db.current;
      assert.equal(yield* holdsOn(state, 1, "one"), 1);
      assert.equal(yield* holdsOn(state, 1, "two"), 0);
      const stale = yield* Effect.flip(holdsOn(state, 2, "one"));
      assert.equal(stale.reason, "unavailable");
      // After the replacement recovers, the interrupted hold is no longer live.
      yield* routerWithStore({ ...options, generation: 2 }, db).recover;
      assert.equal(yield* holdsOn(yield* db.current, 2, "one"), 0);
    }).pipe(Effect.provide(environment))
  );
});

test("an idle check for any provider sees a hold on one, and a route named for the wildcard closes admission", async () => {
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
    grantExclusions: Effect.succeed([]),
  };
  const router = routerWithStore(options, replayStore(options));
  await Effect.runPromise(
    Effect.gen(function* wildcard() {
      yield* TestClock.setTime(now);
      const live = yield* router.admit(request, open);
      let wrote = false;
      const intent = Effect.sync(() => {
        wrote = true;
      });
      const busy = yield* Effect.flip(
        router.withIdleAccount(
          { provider: anyProvider, account: "one" },
          intent
        )
      );
      assert.equal(busy.reason, "capacity");
      assert.equal(wrote, false);
      yield* router.finish(live, { kind: "never_dispatched" });
      yield* router.withIdleAccount(
        { provider: anyProvider, account: "one" },
        intent
      );
      assert.equal(wrote, true);
      listed.push(route("two", anyProvider));
      const refused = yield* Effect.flip(router.admit(request, open));
      assert.equal(refused.reason, "unavailable");
      for (const read of [
        router.enabled(listed),
        router.quotaView(listed),
        router.verifyInventory(listed),
      ]) {
        assert.equal((yield* Effect.flip(read)).reason, "unavailable");
      }
    }).pipe(Effect.provide(environment))
  );
});
