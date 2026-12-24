import assert from "node:assert/strict";

import { Effect, Fiber, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { stateGet } from "iii-effect/state";
import { test, vi } from "vitest";

import { look } from "../src/contracts.ts";
import { events } from "../src/events.ts";
import { KEY, readRecord, SCOPE, swap } from "../src/raising.ts";
import { Followed } from "../src/record.ts";
import { LOGIN } from "./bridge.ts";
import { ALICE, GROUP } from "./homeserver.ts";
import type { Timer } from "./homeserver.ts";
import { world } from "./world.ts";
import type { World } from "./world.ts";

const signal = "!signal:example.org";
const sample = { body: "sample", msgtype: "m.text" };
const live = (id: string) => ({
  id,
  name: `+${id}`,
  state: { state_event: "CONNECTED" },
});

const ready = async (timer?: Timer) => {
  const settings = {
    events: true,
    // Keep a pending /whoami timeout distinct from the one-second gap.
    foundSeconds: 5,
    lookGapSeconds: 1,
    retrySeconds: 15,
    syncSeconds: 25,
  };
  const w = await world(
    timer === undefined ? { settings } : { settings, timer }
  );
  w.wa.logins.push(live(LOGIN), live("41790000077"));
  await w.keep("work");
  await w.keep("signal", "s", "signal");
  w.hs.portal(signal, "s", "elsewhere");
  w.hs.setPortal(signal, "signal", "s");
  await w.acceptInvitations();
  const first = await w.run(call(look, {}));
  assert.ok(first._tag === "Success" && first.success.first);
  w.hs.arrive(GROUP, ALICE, sample);
  return w;
};

const record = call(stateGet, { key: KEY, scope: SCOPE }).pipe(
  Effect.map(Schema.decodeUnknownSync(Followed))
);

const requests = (w: World, stale: string) => {
  const syncs = w.hs.recorded.filter((each) => each.path.endsWith("/sync"));
  const main = syncs.filter(
    ({ query }) => query.since !== undefined && query.since !== stale
  );
  const held = syncs.filter(({ query }) => query.since === stale);
  const snapshots = syncs.filter(({ query }) => query.full_state === "true");
  const whoami = w.wa.recorded.filter((each) => each.path === "/whoami");
  return { main, held, snapshots, whoami };
};

const parked = (until: number) =>
  TestClock.testClockWith((clock) =>
    Effect.promise(async () => {
      await vi.waitFor(
        () => {
          assert.ok(clock.stateUnsafe().sleeps.some(([at]) => at === until));
        },
        { interval: 5, timeout: 3000 }
      );
    })
  );

// Commit as a different process would, without opening the local latch.
const holdElsewhere = (network: string, retryAt: number) =>
  Effect.gen(function* holding() {
    const read = yield* readRecord;
    assert.equal(read.found, "record");
    const { record: before, stored } = read.current;
    const held = [{ network, since: before.since, retry_at: retryAt }];
    const saved = yield* swap(stored, { ...before, held }, before.seq + 1);
    assert.equal(saved.code, undefined);
    return held;
  });

test("a local hold wakes the timer before a later deadline from another worker", async () => {
  const w = await ready();
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* following() {
        yield* holdElsewhere("signal", 60_000);
        yield* Layer.build(events);
        yield* parked(1000);
        yield* parked(15_000);
        assert.deepEqual(
          (yield* record).held?.map((each) => each.retry_at),
          [60_000, 15_000]
        );
      })
    ).pipe(
      Effect.provide(Layer.provideMerge(w.layer("messages"), TestClock.layer()))
    )
  );
});

test("an idle timer finds another worker's hold within one retry interval", async () => {
  // Leave the main loop asleep through both timer ticks.
  const w = await world({
    settings: { events: true, lookGapSeconds: 60, retrySeconds: 15 },
  });
  w.wa.logins.push(live(LOGIN));
  await w.keep("work");
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* following() {
        yield* Layer.build(events);
        yield* parked(60_000);
        const requestsBefore = w.hs.recorded.length;
        yield* TestClock.adjust("15 seconds");
        assert.equal(w.hs.recorded.length, requestsBefore);

        const held = yield* holdElsewhere("whatsapp", 30_000);
        const pending = w.hs.arrive(GROUP, ALICE, sample);
        // Even with the same token, a main look must skip the deferred network.
        assert.equal((yield* call(look, { only: "main" })).raised, 0);
        assert.deepEqual((yield* record).held, held);
        yield* TestClock.adjust("15 seconds");
        yield* Effect.promise(async () => {
          await vi.waitFor(() => {
            assert.deepEqual(
              w.handed.map((event) => event.message_id),
              [pending.event_id]
            );
          });
        });
        yield* parked(45_000);
        assert.deepEqual((yield* record).held, []);
      })
    ).pipe(
      Effect.provide(Layer.provideMerge(w.layer("messages"), TestClock.layer()))
    )
  );
});

for (const busy of [true, false]) {
  test(`a held network retries every 15 seconds while the main poll ${busy ? "delivers immediately" : "waits its full 25 seconds"}`, async () => {
    let expire: (() => void) | undefined;
    const w = await ready((ms, fire) => {
      assert.equal(ms, 25_000);
      expire = fire;
      return () => {
        expire = undefined;
      };
    });
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* following() {
          const clock = yield* TestClock.testClockWith(Effect.succeed);
          const stale = (yield* record).since;
          yield* Layer.build(events);
          yield* parked(1000);
          const original = (yield* record).held?.[0];
          assert.equal(original?.since, stale);
          w.hs.recorded.length = 0;
          w.wa.recorded.length = 0;
          const delivered: string[] = [];
          const retries: number[] = [];
          for (let second = 1; second <= 31; second += 1) {
            if (busy) {
              delivered.push(w.hs.arrive(signal, ALICE, sample).event_id);
            }
            yield* TestClock.adjust("1 second");
            if (second === 1) {
              yield* Effect.promise(async () => {
                await vi.waitFor(() => {
                  assert.equal(requests(w, stale).main.length, 1);
                });
              });
              assert.equal(requests(w, stale).main[0]?.query.timeout, "25000");
            }
            if (second === 26) {
              expire?.();
            }
            yield* Effect.promise(async () => {
              await vi.waitFor(
                () => {
                  if (busy) {
                    // At 15 and 30 both timers are due. A parked retry alone
                    // says nothing about whether the main look has finished.
                    const next = second + 1;
                    const sleeps = clock
                      .stateUnsafe()
                      .sleeps.filter(([at]) => at === next * 1000);
                    assert.equal(sleeps.length, next % 15 === 0 ? 2 : 1);
                  } else {
                    assert.equal(w.hs.held(), 1);
                  }
                  assert.deepEqual(
                    w.handed.map((event) => event.message_id),
                    delivered
                  );
                },
                { interval: 5, timeout: 3000 }
              );
            });
            if (second % 15 === 0) {
              yield* parked((second + 15) * 1000);
              assert.equal(requests(w, stale).whoami.length, second / 15);
            }
            assert.equal((yield* record).held?.[0]?.since, stale);
            if (requests(w, stale).held.length > retries.length) {
              retries.push(second);
            }
          }
          const { main, held, snapshots, whoami } = requests(w, stale);
          // Let the last invocation finish before the worker drains on a stopped clock.
          if (!busy) {
            w.hs.longPoll.on = false;
            w.hs.arrive(signal, ALICE, sample);
            yield* parked(32_000);
          }
          assert.deepEqual(
            main.map(({ query }) => query.timeout),
            Array.from({ length: busy ? 31 : 2 }, () => "25000")
          );
          assert.deepEqual(retries, [15, 30]);
          assert.deepEqual(
            held.map(({ query }) => query.timeout),
            ["0", "0"]
          );
          assert.equal(whoami.length, 2);
          assert.equal(snapshots.length, busy ? 33 : 2);
        })
      ).pipe(
        Effect.provide(
          Layer.provideMerge(w.layer("messages"), TestClock.layer())
        )
      )
    );
  });
}

test("a failed held sync keeps the old position until a later retry delivers the backlog", async () => {
  const w = await ready();
  w.hs.longPoll.on = false;
  await Effect.runPromise(
    Effect.gen(function* retrying() {
      const stale = (yield* record).since;
      const held = yield* call(look, {});
      assert.deepEqual(held.codes, ["logins_unread"]);
      const pending = w.hs.arrive(GROUP, ALICE, sample);
      w.wa.logins.splice(1);
      w.hs.down.since = stale;
      yield* TestClock.adjust("15 seconds");
      const failed = yield* call(look, { only: "held" });
      assert.deepEqual(failed.codes, ["homeserver_unavailable"]);
      assert.equal((yield* record).held?.[0]?.since, stale);
      w.hs.down.since = undefined;
      yield* TestClock.adjust("14 seconds");
      const early = yield* call(look, {});
      assert.equal(early.raised, 0);
      assert.equal(requests(w, stale).held.length, 2);
      yield* TestClock.adjust("1 second");
      const recovered = yield* call(look, { only: "held" });
      assert.equal(recovered.raised, 2);
      assert.deepEqual((yield* record).held, []);
      assert.equal(w.handed.at(-1)?.message_id, pending.event_id);
      assert.equal((yield* call(look, {})).raised, 0);
    }).pipe(
      Effect.provide(Layer.provideMerge(w.layer("messages"), TestClock.layer()))
    )
  );
});

test("a slow held lookup cannot block a healthy delivery or skip arrivals during recovery", async () => {
  const w = await ready();
  w.hs.longPoll.on = false;
  await Effect.runPromise(
    Effect.gen(function* overlapping() {
      const stale = (yield* record).since;
      yield* call(look, {});
      const during = (yield* record).since;
      w.wa.logins.splice(1);
      const gate = Promise.withResolvers<undefined>();
      w.wa.whoamiWait.until = gate.promise;
      yield* TestClock.adjust("15 seconds");
      const retry = yield* Effect.forkChild(call(look, { only: "held" }));
      yield* Effect.promise(async () => {
        await vi.waitFor(() => {
          assert.equal(requests(w, stale).whoami.length, 2);
        });
      });
      const late = w.hs.arrive(GROUP, ALICE, sample);
      const healthy = w.hs.arrive(signal, ALICE, sample);
      const main = yield* call(look, { only: "main" });
      assert.equal(main.raised, 1);
      assert.equal(w.handed.at(-1)?.message_id, healthy.event_id);
      const advanced = (yield* record).since;
      gate.resolve(undefined);
      const recovered = yield* Fiber.join(retry);
      assert.equal(recovered.raised, 1);
      const caught = yield* record;
      assert.equal(caught.since, advanced);
      assert.equal(caught.held?.[0]?.since, during);
      yield* TestClock.adjust("15 seconds");
      const rest = yield* call(look, { only: "held" });
      assert.equal(rest.raised, 1);
      assert.equal(w.handed.at(-1)?.message_id, late.event_id);
      assert.deepEqual((yield* record).held, []);
    }).pipe(
      Effect.provide(Layer.provideMerge(w.layer("messages"), TestClock.layer()))
    )
  );
});
