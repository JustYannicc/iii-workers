import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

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
const scope = {
  organization: "org",
  workspace: "space",
  project: "p",
  product: "service",
  group: "g",
  expiresAt: now + 1000,
};
const first: Route = {
  provider: "lab",
  model: "version",
  account: "one",
  aliases: ["alias"],
  restriction: scope,
  connected: true,
  healthy: true,
  observedAt: now,
  maxStreams: 3,
  billing: "quota",
  windows: [
    {
      bucket: "shared",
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
const second = { ...first, account: "two" };
const who: Principal = {
  caller: "one",
  credential: "credential",
  team: "team",
  admin: false,
  maxConcurrent: 3,
  expiresAt: now + 3000,
  entitlements: [{ ...scope, provider: first.provider }],
};
const request: Request = {
  principal: who,
  verify: Effect.succeed(who),
  model: "alias",
  sessionId: "session",
  estimate: { requests: 1, tokens: 5, micros: 10 },
};
const open = () => Effect.void;
const unsent = { kind: "never_dispatched" } as const;

const fixture = (routes: readonly Route[]) => {
  let available = routes;
  let delay = 0;
  const options = {
    key: Redacted.make(randomUUID()),
    pool: "test",
    generation: 1,
    check: Effect.void,
    maxWaitMs: 1000,
    maxQueue: 2,
    pinMs: 300_000,
    maxAgeMs: 60_000,
    inventory: Effect.gen(function* read() {
      yield* TestClock.adjust(delay);
      return available;
    }),
  };
  const db = replayStore(options);
  const router = routerWithStore(options, db);
  const disable = (route: Route) =>
    db.update((state) =>
      Effect.succeed([
        {
          ...state,
          revision: state.revision + 1,
          exclusions: [{ provider: route.provider, model: route.model }],
        },
        undefined,
      ] as const)
    );
  return {
    router,
    disable,
    inventory: (next: readonly Route[]) => {
      available = next;
    },
    delayRead: (ms: number) => {
      delay = ms;
    },
  };
};

const environment = Layer.merge(
  TestClock.layer(),
  sqlLayer().pipe(Layer.provide(testLayer()))
);

test("a disable blocks a reserved pin but allows the already authorized stream to settle", async () => {
  const { router, disable } = fixture([first, second]);
  await Effect.runPromise(
    Effect.gen(function* policy() {
      yield* TestClock.setTime(now);
      const started = yield* router.admit(request, open);
      yield* router.checkDispatch(started, who, "alias");
      const pinned = yield* router.admit(request, open);
      assert.equal(pinned.account, started.account);
      yield* disable(first);
      assert.equal(
        (yield* Effect.flip(router.checkDispatch(pinned, who, "alias"))).reason,
        "model_unavailable"
      );
      yield* router.finish(pinned, unsent);
      yield* router.finish(started, { kind: "completed" });
      const result = yield* router.snapshot;
      assert.deepEqual(result.streams, []);
      assert.deepEqual(
        result.charges.map((c) => c.amount),
        [1]
      );
    }).pipe(Effect.provide(environment))
  );
});

test("a second attempt gets its own decision and retains the first rejection", async () => {
  const { router, disable } = fixture([first, second]);
  await Effect.runPromise(
    Effect.gen(function* retry() {
      yield* TestClock.setTime(now);
      const initial = yield* router.admit(request, open);
      yield* router.checkDispatch(initial, who, "alias");
      const next = yield* router.retry(
        initial,
        { kind: "rejected", retryAfterSeconds: 10 },
        request,
        open,
        Effect.void
      );
      assert.notEqual(initial.account, next.account);
      yield* disable(second);
      assert.equal(
        (yield* Effect.flip(router.checkDispatch(next, who, "alias"))).reason,
        "model_unavailable"
      );
      yield* router.finish(next, unsent);
      const view = yield* router.snapshot;
      assert.deepEqual(view.charges, []);
      assert.deepEqual(view.streams, [
        {
          provider: first.provider,
          account: initial.account,
          retryAt: now + 10_000,
          count: 0,
        },
      ]);
    }).pipe(Effect.provide(environment))
  );
});

test("metered canonical requests obey a late disable without consuming any of eight limits", async () => {
  const paid = meter(
    { ...first, restriction: null, provider: "gemini-api" },
    "meter",
    now
  );
  const { router, disable } = fixture([paid]);
  await Effect.runPromise(
    Effect.gen(function* metered() {
      yield* TestClock.setTime(now);
      const input = {
        ...request,
        model: paid.model,
        provider: paid.provider,
        metered: true,
      };
      const ticket = yield* router.admit(input, open);
      assert.equal((yield* router.snapshot).charges.length, 8);
      yield* router.checkDispatch(ticket, who, input.model);
      yield* disable(paid);
      assert.equal(
        (yield* Effect.flip(router.checkDispatch(ticket, who, input.model)))
          .reason,
        "model_unavailable"
      );
      yield* router.finish(ticket, unsent);
      assert.deepEqual((yield* router.snapshot).charges, []);
    }).pipe(Effect.provide(environment))
  );
});

test("final verification binds the original spelling, slot, identity and unexpired restriction", async () => {
  const { router, inventory, delayRead } = fixture([first, second]);
  await Effect.runPromise(
    Effect.gen(function* verify() {
      yield* TestClock.setTime(now);
      const ticket = yield* router.admit(request, open);
      assert.equal(ticket.account, first.account);
      const fails = (principal: Principal, name = "alias") =>
        Effect.flip(router.checkDispatch(ticket, principal, name));
      for (const change of [
        { caller: "other" },
        { team: "other" },
        { credential: "other" },
      ]) {
        assert.equal((yield* fails({ ...who, ...change })).reason, "forbidden");
      }
      assert.equal(
        (yield* fails(who, first.model)).reason,
        "model_unavailable"
      );
      assert.equal(
        (yield* fails({ ...who, entitlements: [] })).reason,
        "model_unavailable"
      );
      for (const changed of [
        { ...first, restriction: null },
        { ...first, aliases: [] },
        { ...first, model: "different" },
      ]) {
        inventory([changed, second]);
        assert.equal((yield* fails(who)).reason, "model_unavailable");
      }
      inventory([{ ...first, healthy: false }, second]);
      assert.equal((yield* fails(who)).reason, "capacity");
      inventory([first, second]);
      delayRead(1000);
      assert.equal((yield* fails(who)).reason, "model_unavailable");
      delayRead(2000);
      assert.equal((yield* fails(who)).reason, "forbidden");
      yield* router.finish(ticket, unsent);
      assert.deepEqual((yield* router.snapshot).charges, []);
    }).pipe(Effect.provide(environment))
  );
});
