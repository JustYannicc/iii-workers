// When the shares are worked out: nudges that come together are one run, and each run sets one
// timer for the next reset. A stand-in run records what started it.
import assert from "node:assert/strict";

import { Deferred, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { call, implement, serve, testLayer, waitFor } from "iii-effect";
import { test } from "vitest";

import { setEnabled } from "../src/accounts-contract.ts";
import { BalanceFailed, balanceRun } from "../src/balance-contract.ts";
import type { TriggerKind } from "../src/balance-contract.ts";
import { balanceDefaults } from "../src/balance-settings.ts";
import {
  BalanceTriggers,
  balanceTriggersLayer,
} from "../src/balance-triggers.ts";
import { capacityDefaults } from "../src/capacity-settings.ts";
import { settings } from "../src/settings.ts";
import { historyDefaults } from "../src/usage/history-settings.ts";
import { claudeSpent, accountList } from "./fixtures.ts";
import { harness, instance } from "./harness.ts";

const COALESCE_MS = 40;

const waitForAlarm = (at: number) =>
  TestClock.testClockWith((clock) =>
    waitFor(`an alarm at ${at} ms`, () =>
      clock.stateUnsafe().sleeps.some(([deadline]) => deadline === at)
    )
  );

const fireAlarm = (at: number) =>
  waitForAlarm(at).pipe(Effect.andThen(TestClock.setTime(at)));

const world = (
  nextAt: (call: number) => string | undefined = () => {},
  beforeAnswer: (call: number) => Effect.Effect<void, BalanceFailed> = () =>
    Effect.void
) => {
  const runs: (readonly TriggerKind[])[] = [];
  const fakeRun = implement(balanceRun, ({ trigger }) =>
    Effect.gen(function* fakeBalance() {
      runs.push(trigger);
      const count = runs.length;
      yield* beforeAnswer(count);
      const next = nextAt(count);
      const outcome = { instance: "main", vendors: [] };
      return next === undefined ? outcome : { ...outcome, nextAt: next };
    })
  );
  const layer = Layer.mergeAll(
    serve(fakeRun),
    balanceTriggersLayer({ coalesce: COALESCE_MS })
  ).pipe(
    Layer.provide(
      settings.of({
        ...historyDefaults,
        ...capacityDefaults,
        caps: [],
        timeZone: "UTC",
        balance: { ...balanceDefaults, staleMinutes: 0 },
        connectSeconds: 10,
        instances: [instance],
        listen: "",
        requestSeconds: 5,
        streamIdleSeconds: 120,
        streamTotalMinutes: 25,
      })
    ),
    Layer.provideMerge(testLayer()),
    Layer.provideMerge(TestClock.layer())
  );
  const waitForRun = (count: number) =>
    waitFor(`balancing run ${count}`, () => runs.length >= count, {
      seen: () => runs,
    });
  const within = async (
    effect: Effect.Effect<void, never, BalanceTriggers>
  ) => {
    await Effect.runPromise(
      Effect.gen(function* run() {
        yield* fireAlarm(COALESCE_MS);
        yield* waitForRun(1);
        yield* effect;
        yield* TestClock.adjust("1 second");
      }).pipe(Effect.provide(layer), Effect.scoped)
    );
  };
  return { runs, waitForRun, within };
};

test("a burst of turns is one run, after the run at start", async () => {
  const { runs, waitForRun, within } = world();
  await within(
    Effect.gen(function* burst() {
      const triggers = yield* BalanceTriggers;
      for (let turn = 0; turn < 10; turn += 1) {
        yield* triggers.nudge("main", "turn");
      }
      yield* triggers.nudge("main", "account-change");
      yield* fireAlarm(2 * COALESCE_MS);
      yield* waitForRun(2);
    })
  );
  assert.deepEqual(runs, [["start"], ["turn", "account-change"]]);
});

test("each run sets one timer for the next reset, which runs again then", async () => {
  const resetAt = 160;
  const { runs, waitForRun, within } = world((count) =>
    count === 1 ? new Date(resetAt).toISOString() : undefined
  );
  await within(
    Effect.gen(function* timer() {
      yield* fireAlarm(resetAt);
      yield* fireAlarm(resetAt + COALESCE_MS);
      yield* waitForRun(2);
    })
  );
  assert.deepEqual(runs, [["start"], ["reset"]]);
});

test("staggered nudges during the coalesce window do not leave an empty run behind", async () => {
  const { runs, waitForRun, within } = world();
  await within(
    Effect.gen(function* stagger() {
      const triggers = yield* BalanceTriggers;
      yield* triggers.nudge("main", "turn");
      yield* waitForAlarm(2 * COALESCE_MS);
      yield* TestClock.adjust("10 millis");
      yield* triggers.nudge("main", "account-change");
      yield* fireAlarm(2 * COALESCE_MS);
      yield* waitForRun(2);
    })
  );
  assert.deepEqual(runs, [["start"], ["turn", "account-change"]]);
});

test("a stale request during a run queues nothing, but a new turn queues one more run", async () => {
  const finished = Deferred.makeUnsafe<undefined>();
  const { runs, waitForRun, within } = world(undefined, (count) =>
    count === 2 ? Deferred.await(finished) : Effect.void
  );
  await within(
    Effect.gen(function* inFlight() {
      const triggers = yield* BalanceTriggers;
      yield* triggers.nudge("main", "account-change");
      yield* fireAlarm(2 * COALESCE_MS);
      yield* waitForRun(2);
      yield* triggers.request("main");
      yield* triggers.nudge("main", "turn");
      yield* Deferred.succeed(finished, undefined);
      yield* fireAlarm(3 * COALESCE_MS);
      yield* waitForRun(3);
    })
  );
  assert.deepEqual(runs, [["start"], ["account-change"], ["turn"]]);
});

test("proxy read failures back off exponentially, cap the wait and reset after success", async () => {
  const { runs, waitForRun, within } = world(undefined, (count) =>
    count <= 9 || count === 11
      ? Effect.fail(
          new BalanceFailed({
            instance: "main",
            reason: "InstanceUnreachable",
            step: "read accounts",
          })
        )
      : Effect.void
  );
  await within(
    Effect.gen(function* backoff() {
      const triggers = yield* BalanceTriggers;
      let at = COALESCE_MS;
      const delays = [
        2000,
        4000,
        8000,
        16_000,
        32_000,
        64_000,
        128_000,
        256_000,
        300_000,
        COALESCE_MS,
        2000,
      ];
      for (const [index, delay] of delays.entries()) {
        yield* triggers.nudge("main", "turn");
        yield* triggers.nudge("main", "account-change");
        at += delay;
        yield* waitForAlarm(at);
        yield* TestClock.setTime(at - 1);
        assert.equal(runs.length, index + 1);
        yield* fireAlarm(at);
        yield* waitForRun(index + 2);
      }
    })
  );
  assert.deepEqual(runs.at(-1), ["turn", "account-change"]);
});

test("disabling an account nudges the selected instance", async () => {
  const nudges: [string, TriggerKind][] = [];
  const stub = harness(
    {
      "auth-files": { body: accountList },
      "PATCH auth-files/status": { body: { status: "ok" } },
    },
    {
      instances: [
        instance,
        { ...instance, name: "second", url: "https://second.example.com" },
      ],
      balanceTriggers: {
        nudge: (name, trigger) =>
          Effect.sync(() => {
            nudges.push([name, trigger]);
          }),
        request: () => Effect.void,
      },
    }
  );
  const result = await stub.run(
    call(setEnabled, {
      instance: "second",
      enabled: false,
      index: claudeSpent.auth_index,
    })
  );
  assert.equal(result._tag, "Success");
  assert.equal(
    stub.seen.find(({ method }) => method === "PATCH")?.url.hostname,
    "second.example.com"
  );
  assert.deepEqual(nudges, [["second", "account-change"]]);
});
