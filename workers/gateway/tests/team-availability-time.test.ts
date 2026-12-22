import assert from "node:assert/strict";

import { Effect, Fiber } from "effect";
import { withConfirmation } from "iii-effect-adapters/generation";
import { test } from "vitest";

import type { State } from "../src/routing/store.ts";
import { assessInventory } from "../src/team/availability-worker.ts";
import { ScheduledProbe } from "../src/team/idle-probe.ts";
import { managedInventory } from "../src/team/managed-recovery.ts";
import { teamAvailability } from "../src/team/team-availability.ts";
import { meter } from "./routing-meter.ts";
import { route } from "./team-dispatch-fixture.ts";
import { configFor } from "./team-vault-fixture.ts";

const config = configFor("fixture");
const now = route.observedAt;
const empty: State = {
  keyId: "unused",
  revision: 0,
  generation: 1,
  active: [],
  settled: [],
  pins: [],
  exclusions: [],
  cooldowns: [],
};
const peer = {
  ...route,
  account: "two",
  windows: route.windows.map((w) => ({ ...w, bucket: "other" })),
};

test("an unrelated paid minute reset cannot hide an available subscription", () => {
  const paid = meter(
    { ...route, provider: "gemini-api", model: "gemini-3.6-flash" },
    "service",
    59_999
  );
  const subscription = { ...route, provider: "codex" };
  assert.equal(paid.windows[0]?.resetAt, 60_000);
  assert.deepEqual(
    teamAvailability(config, [paid, subscription], empty, new Set(), now),
    { reason: "candidate", until: now + 60_000 }
  );
  assert.equal(
    teamAvailability(
      config,
      [paid, { ...subscription, provider: paid.provider }],
      empty,
      new Set(),
      now
    ),
    undefined
  );
});

test("a scheduled reader joining after a pause cannot publish the earlier request's inventory", async () => {
  const entry = new URL(
    `data:text/javascript,${encodeURIComponent(`
    import { parentPort } from "node:worker_threads";
    parentPort.once("message", () => {
      parentPort.postMessage({ reason: "candidate", until: Date.now() + 60_000 });
      parentPort.close();
    });
  `)}`
  );
  let pauses = 0;
  const completedPauses = () => pauses;
  const token = withConfirmation(
    { pool: config.pool, owner: config.owner, generation: 1 },
    {
      completedPauses,
      fresh: () => true,
      wait: Effect.succeed(true),
      fault: Effect.void,
    }
  );
  const assess = assessInventory(entry, config, token, false);
  const started = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const joined = Promise.withResolvers<undefined>();
  let calls = 0;
  const inventory = managedInventory(
    {
      completedPauses,
      inventory: async () => {
        calls += 1;
        started.resolve(undefined);
        await release.promise;
        return [route];
      },
    },
    config.slots,
    Effect.void,
    () => true
  );
  await Effect.runPromise(
    Effect.gen(function* joinAcrossPause() {
      const request = yield* Effect.forkChild(inventory.read);
      yield* Effect.promise(async () => {
        await started.promise;
      });
      pauses += 1;
      const scheduled = yield* Effect.forkChild(
        inventory
          .join(() => {
            joined.resolve(undefined);
          })
          .pipe(Effect.provideService(ScheduledProbe, () => true))
      );
      yield* Effect.promise(async () => {
        await joined.promise;
      });
      release.resolve(undefined);
      const rows = yield* Fiber.join(scheduled);
      assert.equal(rows, yield* Fiber.join(request));
      assert.equal(calls, 1);
      assert.equal(yield* Effect.isFailure(assess(rows)), true);
      assert.equal((yield* assess(yield* inventory.read)).reason, "candidate");
      assert.equal(calls, 2);
    })
  );
});

test("a slow shared inventory cannot distinguish a blank from a timed-out slot", () => {
  const blank = {
    ...route,
    connected: false,
    healthy: false,
    observedAt: 0,
    windows: [],
  };
  const observe = (rows: readonly (typeof route)[], inventoryMs = Infinity) =>
    teamAvailability(config, rows, empty, new Set(), now, { inventoryMs });
  assert.equal(observe([blank], 10)?.reason, "no_reading");
  assert.equal(observe([blank]), undefined);
  assert.equal(observe([blank], 5000), undefined);
  for (const ms of [10, 10_000, 12_000]) {
    assert.equal(observe([{ ...blank, connected: true }], ms), undefined);
  }
  assert.equal(observe([blank], 20_007), undefined);
  assert.equal(observe([blank, peer], 20_007)?.reason, "candidate");
  const blocked = new Set([blank.account]);
  const held = (row: typeof route, inventoryMs: number) =>
    teamAvailability(config, [row], empty, blocked, now, { inventoryMs });
  assert.equal(held(blank, 10)?.reason, "blocked");
  assert.equal(held(blank, 5000), undefined);
  assert.equal(held({ ...blank, connected: true }, 10_000), undefined);
  assert.equal(held({ ...route, observedAt: now - 61_000 }, 10), undefined);
  assert.equal(
    observe([{ ...blank, observedAt: now - 61_000 }], 10),
    undefined
  );
});

const assess = (
  rows: readonly (typeof route)[],
  state: State,
  local: number,
  db: number
) =>
  teamAvailability(config, rows, state, new Set(), local, { databaseTime: db });

test("a reset during journal reads and decoding invalidates the database observation", () => {
  const databaseTime = now + 500;
  const expiring = {
    ...route,
    windows: route.windows.map((w) => ({ ...w, resetAt: databaseTime + 150 })),
  };
  const observe = (databaseAgeMs: number) =>
    teamAvailability(
      config,
      [expiring],
      empty,
      new Set(),
      now + databaseAgeMs,
      {
        databaseTime,
        databaseAgeMs,
      }
    );
  assert.deepEqual(observe(100), { reason: "candidate", until: now + 150 });
  assert.equal(observe(150), undefined);
  assert.equal(observe(200), undefined);
});

test("a candidate must pass on both clocks and expires at the earlier deadline", () => {
  const cooling = {
    ...empty,
    cooldowns: [{ ...route, retryAt: now + 500 }],
  };
  assert.equal(assess([route], cooling, now + 800, now), undefined);
  assert.equal(assess([route], cooling, now, now + 800), undefined);
  assert.equal(assess([route], empty, now, now - 1), undefined);
  assert.deepEqual(assess([route, peer], cooling, now, now + 800), {
    reason: "candidate",
    until: now + 59_200,
  });
  assert.deepEqual(assess([route], cooling, now, now + 300), {
    reason: "blocked",
    until: now + 200,
  });
  // Different accounts would be available on each clock.
  const expiring = {
    ...peer,
    windows: peer.windows.map((w) => ({ ...w, resetAt: now + 400 })),
  };
  assert.equal(assess([route, expiring], cooling, now + 800, now), undefined);
});
