// Requests that share a kept inventory still spend each place and each amount
// once, because both are counted in the locked route state.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Layer, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import type { Route } from "pool-routing";
import { test } from "vitest";

import { routerWithStore } from "../src/routing/router.ts";
import { changeCount } from "../src/routing/shared-read.ts";
import { refusal } from "../src/routing/types.ts";
import type { Request } from "../src/routing/types.ts";
import { managedInventory } from "../src/team/managed-recovery.ts";
import { meter } from "./routing-meter.ts";
import { replayStore } from "./routing-shadow.ts";
import { route } from "./team-dispatch-fixture.ts";

const environment = Layer.merge(
  TestClock.layer(),
  sqlLayer().pipe(Layer.provide(testLayer()))
);

const setup = (read: () => Route) =>
  Effect.gen(function* openRouter() {
    yield* TestClock.setTime(route.observedAt);
    const first = read();
    let reads = 0;
    const inventory = managedInventory(
      {
        inventory: async () => {
          reads += 1;
          return await Promise.resolve([read()]);
        },
      },
      [
        {
          account: first.account,
          provider: first.provider,
          service: first.billing === "metered",
          inactive: false,
        },
      ],
      Effect.void,
      undefined,
      changeCount()
    );
    const options = {
      inventory: inventory.read,
      joinInventory: inventory.join,
      key: Redacted.make(randomUUID()),
      pool: "test",
      generation: 1,
      check: Effect.void,
      maxWaitMs: 5000,
      maxQueue: 200,
      pinMs: 300_000,
      maxAgeMs: 60_000,
    };
    const router = routerWithStore(options, replayStore(options));
    const submit = (extra: Partial<Request> = {}) => {
      const caller = randomUUID();
      const principal = {
        caller,
        credential: caller,
        team: "a",
        maxConcurrent: 1,
        entitlements: [],
        admin: false,
        expiresAt: route.observedAt + 600_000,
      };
      return router
        .admit(
          {
            principal,
            verify: Effect.succeed(principal),
            model: first.model,
            estimate: { requests: 1 },
            ...extra,
          },
          () => Effect.void
        )
        .pipe(Effect.result);
    };
    return { router, submit, reads: () => reads };
  });

const together = <A, E, R>(count: number, one: () => Effect.Effect<A, E, R>) =>
  Effect.all(Array.from({ length: count }, one), { concurrency: "unbounded" });

test("56 requests on one inventory get 55 places, and the next one waits for a place that is given back", async () => {
  await Effect.runPromise(
    Effect.gen(function* places() {
      const { router, submit, reads } = yield* setup(() => ({
        ...route,
        maxStreams: 55,
        windows: route.windows.map((w) => ({
          ...w,
          limit: 1000,
          remaining: 1000,
        })),
      }));
      const results = yield* together(56, () => submit());
      const placed = results.filter((r) => r._tag === "Success");
      assert.equal(placed.length, 55);
      assert.equal((yield* submit())._tag, "Failure");
      const [ticket] = placed;
      assert.ok(ticket);
      yield* router.finish(ticket.success, { kind: "never_dispatched" });
      const results2 = yield* together(2, () => submit());
      assert.equal(results2.filter((r) => r._tag === "Success").length, 1);
      assert.equal(reads(), 1);
    }).pipe(Effect.provide(environment))
  );
});

test("requests on one inventory never spend the last of a budget twice", async () => {
  await Effect.runPromise(
    Effect.gen(function* money() {
      const { submit, reads } = yield* setup(() => ({
        ...meter(route, route.account, route.observedAt),
        model: "gemini-3.6-flash",
        maxStreams: 100,
      }));
      // Each budget has 100. Three times 30 fit, a fourth does not.
      const results = yield* together(8, () =>
        submit({
          metered: true,
          provider: route.provider,
          estimate: { requests: 1, tokens: 1, micros: 30 },
        })
      );
      assert.equal(results.filter((r) => r._tag === "Success").length, 3);
      assert.equal(reads(), 1);
    }).pipe(Effect.provide(environment))
  );
});

test("an inventory is not kept past the reset of one of its windows", async () => {
  await Effect.runPromise(
    Effect.gen(function* reset() {
      let resetAt = route.observedAt + 200;
      const { submit, reads } = yield* setup(() => ({
        ...route,
        maxStreams: 100,
        windows: route.windows.map((w) => ({ ...w, resetAt })),
      }));
      assert.equal((yield* submit())._tag, "Success");
      yield* TestClock.adjust(199);
      assert.equal((yield* submit())._tag, "Success");
      assert.equal(reads(), 1);
      resetAt += 59_000;
      yield* TestClock.adjust(1);
      assert.equal((yield* submit())._tag, "Success");
      assert.equal(reads(), 2);
    }).pipe(Effect.provide(environment))
  );
});

test("a request whose check failed before its turn takes no place", async () => {
  await Effect.runPromise(
    Effect.gen(function* failed() {
      const { router, submit } = yield* setup(() => route);
      const refused = yield* submit({
        prepare: Effect.fail(refusal("unavailable")),
      });
      assert.equal(refused._tag, "Failure");
      assert.equal(refused.failure.reason, "unavailable");
      assert.deepEqual((yield* router.snapshot).streams, []);
      assert.equal((yield* submit())._tag, "Success");
    }).pipe(Effect.provide(environment))
  );
});
