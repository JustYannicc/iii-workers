import assert from "node:assert/strict";
import { readdirSync } from "node:fs";

import { Effect, Fiber } from "effect";
import { test } from "vitest";

import { auditTransitions } from "../src/team/audit-health.ts";
import { usageReporter } from "../src/team/health-file.ts";
import { idleProbe } from "../src/team/idle-probe.ts";
import { managedInventory } from "../src/team/managed-recovery.ts";
import { route } from "./team-dispatch-fixture.ts";
import { directory } from "./team-vault-fixture.ts";

const slots = [
  {
    account: route.account,
    provider: route.provider,
    service: false,
    inactive: false,
  },
];

test("active inventory finishes its existing read, then refuses a new read while suspended", async () => {
  await Effect.runPromise(
    Effect.gen(function* activeInventory() {
      const started = Promise.withResolvers<undefined>();
      const answer = Promise.withResolvers<readonly (typeof route)[]>();
      let fresh = true;
      let calls = 0;
      const inventory = managedInventory(
        {
          inventory: async () => {
            calls += 1;
            started.resolve(undefined);
            return await answer.promise;
          },
        },
        slots,
        Effect.void,
        () => fresh
      );

      const inFlight = yield* Effect.forkChild(inventory.read, {
        startImmediately: true,
      });
      yield* Effect.promise(async () => {
        await started.promise;
      });
      fresh = false;
      answer.resolve([route]);
      assert.deepEqual(yield* Fiber.join(inFlight), [route]);
      assert.equal(calls, 1);
      assert.equal(yield* Effect.isFailure(inventory.read), true);
      assert.equal(calls, 1);
    })
  );
});

test("an idle probe that wakes after suspension never starts a provider inventory read", async () => {
  await Effect.runPromise(
    Effect.gen(function* idle() {
      const entered = Promise.withResolvers<undefined>();
      const proceed = Promise.withResolvers<undefined>();
      const finished = Promise.withResolvers<undefined>();
      let fresh = true;
      let calls = 0;
      const inventory = managedInventory(
        {
          inventory: async () => {
            calls += 1;
            return await Promise.resolve([route]);
          },
        },
        slots,
        Effect.void,
        () => fresh
      );
      const runtime = {
        isStopped: () => false,
        fresh: () => fresh,
        run: <A, E, R>(body: Effect.Effect<A, E, R>) =>
          Effect.gen(function* waitForProbe() {
            entered.resolve(undefined);
            yield* Effect.promise(async () => {
              await proceed.promise;
            });
            return yield* body.pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  finished.resolve(undefined);
                })
              )
            );
          }),
      };
      const task = yield* Effect.forkChild(
        idleProbe(
          runtime,
          inventory,
          () => false,
          { healthy: true },
          new Set()
        ),
        { startImmediately: true }
      );
      yield* Effect.promise(async () => {
        await entered.promise;
      });
      fresh = false;
      proceed.resolve(undefined);
      yield* Effect.promise(async () => {
        await finished.promise;
      });
      assert.equal(calls, 0);
      yield* Fiber.interrupt(task);
    })
  );
});

test("health publishers leave no new sample until the writer can confirm the lease", async () => {
  await Effect.runPromise(
    Effect.gen(function* publishReadings() {
      const dir = yield* directory;
      let current = false;
      const audit = auditTransitions(
        Effect.succeed(false),
        `${dir}/audit`,
        () => current
      );
      const usage = usageReporter(
        Effect.succeed(true),
        `${dir}/usage`,
        () => current
      );
      yield* audit;
      yield* usage;
      assert.deepEqual(readdirSync(dir), []);
      current = true;
      yield* audit;
      yield* usage;
      assert.deepEqual(readdirSync(dir).toSorted(), ["audit", "usage"]);
    }).pipe(Effect.scoped)
  );
});
