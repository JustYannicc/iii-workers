import assert from "node:assert/strict";

import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Layer,
  Redacted,
} from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { LeaseLost } from "iii-effect-adapters/generation";
import { RefusedBy } from "iii-effect-adapters/pool-runtime";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import { test } from "vitest";

import type { LeftOut } from "../src/proxy/left-out.ts";
import { RoutingError, routerWithStore } from "../src/routing/router.ts";
import { shareRead } from "../src/routing/shared-read.ts";
import {
  idleProbe,
  inventorySkipped,
  nextProbe,
} from "../src/team/idle-probe.ts";
import { managedInventory } from "../src/team/managed-recovery.ts";
import { WriterSignals } from "../src/team/writer-signals.ts";
import { replayStore } from "./routing-shadow.ts";
import { route } from "./team-dispatch-fixture.ts";
import { configFor } from "./team-vault-fixture.ts";
import { collectSignals } from "./writer-signals.ts";

const live = {
  isStopped: () => false,
  fresh: () => true,
  run: <A, E, R>(body: Effect.Effect<A, E, R>) => body,
};

test("a lease starts cold, probes at :35 and skips only missed minutes", async () => {
  await Effect.runPromise(
    Effect.gen(function* exercise() {
      const { signals, events, missed } = collectSignals();
      const observed: number[] = [];
      const ledger = { healthy: false };
      const inventory = {
        read: Effect.gen(function* read() {
          observed.push(yield* Clock.currentTimeMillis);
          if (observed.length === 1) {
            return yield* Effect.fail("unavailable");
          }
          if (observed.length === 2) {
            yield* Effect.sleep(75_000);
          }
        }),
      };
      yield* TestClock.setTime(0);
      const task = yield* Effect.forkChild(
        idleProbe(live, inventory, () => false, ledger, new Set()).pipe(
          Effect.provideService(WriterSignals, signals)
        ),
        { startImmediately: true }
      );
      assert.deepEqual(observed, []);
      assert.deepEqual(events, []);
      ledger.healthy = true;
      yield* TestClock.setTime(100);
      assert.deepEqual(observed, [100]);
      assert.deepEqual(events, ["scheduled_inventory_unavailable"]);
      yield* TestClock.setTime(154_999);
      assert.deepEqual(observed, [100, 35_000]);
      yield* TestClock.setTime(155_000);
      assert.deepEqual(observed, [100, 35_000, 155_000]);
      yield* TestClock.setTime(215_000);
      assert.deepEqual(observed, [100, 35_000, 155_000, 215_000]);
      yield* Fiber.interrupt(task);
      assert.deepEqual(events, [
        "scheduled_inventory_unavailable",
        "scheduled_inventory_available",
        "scheduled_inventory_skipped",
        "scheduled_inventory_available",
        "scheduled_inventory_available",
      ]);
      assert.deepEqual(missed, ["proxy_failed", "still_reading"]);
      assert.equal(nextProbe(35_000), 95_000);
    }).pipe(Effect.provide(TestClock.layer()))
  );
});

const out = (position: number): LeftOut => ({
  accounts: [{ position, provider: "codex", reason: "credits_available" }],
  order: "0123456789abcdef",
  read: [],
  withoutWeek: [],
});

test("a missed read says why, and the accounts left out stay with the inventory that named them", async () => {
  const { signals, events, missed } = collectSignals();
  const reads: Effect.Effect<number, RoutingError | typeof inventorySkipped>[] =
    [
      Effect.succeed(1),
      Effect.fail(inventorySkipped),
      Effect.fail(
        new RoutingError({
          reason: "unavailable",
          inventory: "timeout",
          retryAfterSeconds: 5,
        })
      ),
      Effect.succeed(2),
    ];
  const told: (LeftOut | undefined)[] = [];
  const inventory = {
    read: Effect.suspend(() => reads.shift() ?? Effect.succeed(2)),
    leftOut: out,
  };
  await Effect.runPromise(
    Effect.gen(function* exercise() {
      yield* TestClock.setTime(0);
      const task = yield* Effect.forkChild(
        idleProbe(
          live,
          inventory,
          () => false,
          { healthy: true },
          new Set()
        ).pipe(
          Effect.provideService(WriterSignals, {
            ...signals,
            leftOut: (what) => {
              told.push(what);
            },
          })
        ),
        { startImmediately: true }
      );
      for (const at of [35_000, 95_000, 155_000]) {
        yield* TestClock.setTime(at);
      }
      yield* Fiber.interrupt(task);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.deepEqual(events, [
    "scheduled_inventory_available",
    "scheduled_inventory_skipped",
    "scheduled_inventory_unavailable",
    "scheduled_inventory_available",
  ]);
  assert.deepEqual(missed, ["lease", "proxy_slow"]);
  // A read that never began takes nothing back. One that failed knows nothing.
  assert.deepEqual(told, [out(1), undefined, out(2)]);
});

const lost = Effect.fail(new LeaseLost());
const failing = (error: RoutingError | string | symbol) => ({
  ...live,
  read: Effect.fail(error),
});
// The gate as the pool's runtime: told by the checks, the closest one first.
const gated = (...checks: string[]) => ({
  ...live,
  read: Effect.void,
  run: () =>
    RefusedBy.pipe(
      Effect.flatMap((refused) => {
        for (const check of checks) {
          refused?.(check);
        }
        return lost;
      })
    ),
});

test.each([
  { why: "route", from: gated("route", "readiness") },
  { why: "ledger", from: gated("ledger", "readiness") },
  { why: "lease", from: gated("lease") },
  { why: "busy", from: gated("busy") },
  { why: "slow_check", from: gated("slow_check", "readiness") },
  // A check this list doesn't know, and a refusal nobody explained.
  { why: "unknown", from: gated("readiness") },
  { why: "unknown", from: gated() },
  { why: "lease", from: { ...failing("unused"), fresh: () => false } },
  { why: "lease", from: failing(inventorySkipped) },
  {
    why: "proxy_slow",
    from: failing(
      new RoutingError({
        reason: "unavailable",
        inventory: "timeout",
        retryAfterSeconds: 5,
      })
    ),
  },
  { why: "proxy_failed", from: failing("refused") },
])("an inventory that gives nothing says $why", async ({ why, from }) => {
  const { signals, events, missed } = collectSignals();
  await Effect.runPromise(
    Effect.gen(function* exercise() {
      const task = yield* Effect.forkChild(
        idleProbe(from, from, () => false, { healthy: true }, new Set()).pipe(
          Effect.provideService(WriterSignals, signals)
        ),
        { startImmediately: true }
      );
      yield* TestClock.setTime(1);
      yield* Fiber.interrupt(task);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.deepEqual(missed, [why]);
  assert.deepEqual(events, [
    why.startsWith("proxy_")
      ? "scheduled_inventory_unavailable"
      : "scheduled_inventory_skipped",
  ]);
});

test("a writer that wakes too late says so, and a good inventory says nothing", async () => {
  const { signals, events, missed } = collectSignals();
  let now = 0;
  let wakes = 0;
  const nanos = () => BigInt(now) * 1_000_000n;
  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => now,
    currentTimeMillis: Effect.sync(() => now),
    currentTimeNanosUnsafe: nanos,
    currentTimeNanos: Effect.sync(nanos),
    monotonicTimeNanosUnsafe: nanos,
    monotonicTimeNanos: Effect.sync(nanos),
    sleep: (duration) =>
      Effect.sync(() => {
        wakes += 1;
        now += Duration.toMillis(duration) + (wakes === 1 ? 5000 : 0);
      }),
  };
  await Effect.runPromise(
    idleProbe(
      live,
      { read: Effect.void },
      () => wakes === 3,
      { healthy: true },
      new Set()
    ).pipe(
      Effect.provideService(WriterSignals, signals),
      Effect.provideService(Clock.Clock, clock)
    )
  );
  assert.deepEqual(missed, ["late"]);
  assert.deepEqual(events, [
    "scheduled_inventory_available",
    "scheduled_inventory_skipped",
    "scheduled_inventory_available",
  ]);
});

test.each(["expired", "draining", "lost"])(
  "no scheduled read starts when the writer is %s",
  async (state) => {
    await Effect.runPromise(
      Effect.gen(function* exercise() {
        const { signals, events } = collectSignals();
        const check = yield* Deferred.make<undefined>();
        const proceed = yield* Deferred.make<undefined>();
        let closed = false;
        let calls = 0;
        const runtime = {
          isStopped: () => closed && state === "lost",
          fresh: () => !(closed && state === "expired"),
          run: <A, E, R>(body: Effect.Effect<A, E, R>) =>
            Deferred.succeed(check, undefined).pipe(
              Effect.andThen(Deferred.await(proceed)),
              Effect.andThen(body)
            ),
        };
        const task = yield* Effect.forkChild(
          idleProbe(
            runtime,
            {
              read: Effect.sync(() => {
                calls += 1;
              }),
            },
            () => closed && state === "draining",
            { healthy: true },
            new Set()
          ).pipe(Effect.provideService(WriterSignals, signals))
        );
        yield* Deferred.await(check);
        closed = true;
        yield* Deferred.succeed(proceed, undefined);
        yield* TestClock.adjust(120_000);
        assert.equal(calls, 0);
        assert.deepEqual(
          [...new Set(events)],
          state === "expired" ? ["scheduled_inventory_skipped"] : []
        );
        yield* Fiber.interrupt(task);
      }).pipe(Effect.provide(TestClock.layer()))
    );
  }
);

test("admission joins a running idle probe and a planned stop lets the read finish", async () => {
  await Effect.runPromise(
    Effect.gen(function* exercise() {
      const started = yield* Deferred.make<undefined>();
      const release = yield* Deferred.make<undefined>();
      let calls = 0;
      let closing = false;
      const inventory = shareRead(
        Effect.gen(function* read() {
          calls += 1;
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(release);
          return [];
        })
      );
      const task = yield* Effect.forkChild(
        idleProbe(live, inventory, () => closing, { healthy: true }, new Set())
      );
      yield* Deferred.await(started);
      const admission = yield* Effect.forkChild(inventory.read, {
        startImmediately: true,
      });
      closing = true;
      yield* Deferred.succeed(release, undefined);
      assert.deepEqual(yield* Fiber.join(admission), []);
      yield* Fiber.join(task);
      assert.equal(calls, 1);
    })
  );
});

test.each(["draining", "expired", "takeover", "current"])(
  "a scheduled replacement rechecks a %s writer after the cancelled read cleans up",
  async (state) => {
    await Effect.runPromise(
      Effect.gen(function* exercise() {
        let calls = 0;
        const { signals, events } = collectSignals();
        let checks = 0;
        let changed = false;
        const cleaned = yield* Deferred.make<undefined>();
        const cleaning = yield* Deferred.make<undefined>();
        const observed = yield* Deferred.make<undefined>();
        const lease = Effect.suspend(() => {
          checks += 1;
          return changed && state === "takeover"
            ? Effect.fail("lost")
            : Effect.void;
        });
        const transport = managedInventory(
          {
            inventory: async () => {
              calls += 1;
              return await Promise.resolve([route]);
            },
          },
          [
            {
              account: route.account,
              provider: route.provider,
              service: false,
              inactive: false,
            },
          ],
          lease
        );
        let first = true;
        // Hold the cancelled detached reader in its finalizer, so the
        // scheduled reader must subscribe before it can start a new read.
        const shared = shareRead(
          Effect.suspend(() => {
            if (!first) {
              return transport.read;
            }
            first = false;
            return Effect.never.pipe(
              Effect.ensuring(
                Deferred.succeed(cleaning, undefined).pipe(
                  Effect.andThen(Deferred.await(cleaned))
                )
              )
            );
          })
        );
        const old = yield* Effect.forkChild(shared.read, {
          startImmediately: true,
        });
        old.interruptUnsafe();
        yield* Deferred.await(cleaning);
        const task = yield* Effect.forkChild(
          idleProbe(
            {
              ...live,
              fresh: () => !(changed && state === "expired"),
            },
            shared,
            () => changed && state === "draining",
            { healthy: true },
            new Set()
          ).pipe(
            Effect.provideService(WriterSignals, {
              ...signals,
              record: (code) => {
                signals.record(code);
                Deferred.doneUnsafe(observed, Effect.succeed(undefined));
              },
            })
          ),
          { startImmediately: true }
        );
        assert.equal(checks, 0);
        changed = true;
        yield* Deferred.succeed(cleaned, undefined);
        yield* state === "draining"
          ? Fiber.join(task)
          : Deferred.await(observed);
        yield* Fiber.interrupt(task);
        assert.equal(checks, 1);
        const expected = state === "current" ? 1 : 0;
        assert.equal(calls, expected);
        assert.deepEqual(
          events,
          state === "draining"
            ? []
            : [
                state === "current"
                  ? "scheduled_inventory_available"
                  : "scheduled_inventory_skipped",
              ]
        );
        // Ordinary reads and fair admission use the same source without
        // the scheduler's extra lease check, even after a failed handoff.
        yield* transport.read;
        yield* transport.join((ready) => {
          assert.equal(ready(), false);
        });
        assert.equal(checks, 1);
        assert.equal(calls, expected + 2);
      })
    );
  }
);

test("discovery, admission and dispatch have no scheduled start guard", async () => {
  const user = {
    caller: "caller",
    credential: "credential",
    team: "team",
    admin: false,
    entitlements: [],
    expiresAt: route.observedAt + 3000,
    maxConcurrent: 1,
  };
  let reads = 0;
  const inventory = managedInventory(
    {
      inventory: async () => {
        reads += 1;
        return await Promise.resolve([route]);
      },
    },
    [
      {
        account: route.account,
        provider: route.provider,
        inactive: false,
        service: false,
      },
    ],
    Effect.die("unexpected scheduled check")
  );
  const options = {
    ...configFor("/unused"),
    generation: 1,
    key: Redacted.make("synthetic"),
    check: Effect.void,
    inventory: inventory.read,
    joinInventory: inventory.join,
  };
  const router = routerWithStore(options, replayStore(options));
  await Effect.runPromise(
    Effect.gen(function* exercise() {
      yield* TestClock.setTime(route.observedAt);
      yield* router.discover(user);
      assert.equal(reads, 1);
      const ticket = yield* router.admit(
        {
          principal: user,
          verify: Effect.succeed(user),
          provider: route.provider,
          model: route.model,
          estimate: { requests: 1, tokens: 5, micros: 10 },
        },
        () => Effect.void
      );
      assert.equal(reads, 2);
      yield* router.checkDispatch(ticket, user, route.model);
      assert.equal(reads, 3);
      yield* router.finish(ticket, { kind: "completed" });
    }).pipe(
      Effect.provide(
        Layer.merge(
          TestClock.layer(),
          sqlLayer().pipe(Layer.provide(testLayer()))
        )
      )
    )
  );
});

test("a scheduled probe joining admission learns that the lease check skipped the shared read", async () => {
  await Effect.runPromise(
    Effect.gen(function* joined() {
      const { signals, events } = collectSignals();
      const checked = yield* Deferred.make<undefined>();
      const observed = yield* Deferred.make<undefined>();
      let calls = 0;
      const inventory = managedInventory(
        {
          inventory: async () => {
            calls += 1;
            return await Promise.resolve([]);
          },
        },
        [],
        Deferred.await(checked),
        () => false
      );
      const request = yield* Effect.forkChild(
        Effect.isFailure(inventory.read),
        { startImmediately: true }
      );
      const task = yield* Effect.forkChild(
        idleProbe(
          live,
          inventory,
          () => false,
          { healthy: true },
          new Set()
        ).pipe(
          Effect.provideService(WriterSignals, {
            ...signals,
            record: (code) => {
              signals.record(code);
              Deferred.doneUnsafe(observed, Effect.succeed(undefined));
            },
          })
        ),
        { startImmediately: true }
      );
      yield* Deferred.succeed(checked, undefined);
      yield* Deferred.await(observed);
      assert.equal(yield* Fiber.join(request), true);
      assert.equal(calls, 0);
      assert.deepEqual(events, ["scheduled_inventory_skipped"]);
      yield* Fiber.interrupt(task);
    })
  );
});
