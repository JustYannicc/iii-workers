// What may go wrong while a watch is on: observers that come and go, lost
// answers, calls in between, and records of another version.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, memoryState } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import { test } from "vitest";

import { attendance, isFor } from "../src/watch-heard.ts";
import {
  begin,
  card,
  kindsOf,
  kindsTold,
  run,
  setup,
  status,
  wait,
} from "./support/watch.ts";

const asObject = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Unknown)
);
const SCOPE = "watches/stand-in::card";
const stored = (id: string) => call(stateGet, { key: id, scope: SCOPE });
// What an observer filters on to hear of one kind only.
const CLOSED = { $any: { "@.kind": { $eq: "closed" } } };

test("an observer is there for its watch whatever else it filters on", () => {
  for (const filter of [
    { "input.watch_id": { $eq: "w1" } },
    { "input.watch_id": { $in: ["w0", "w1"] } },
    { "input.items": CLOSED, "input.watch_id": { $eq: "w1" } },
    { $and: [{ "output.watch_id": { $eq: "w1" } }] },
    { $or: [{ "input.watch_id": "w1" }, { "input.watch_id": "w2" }] },
    { "input.watch_id": { $prefix: "w" } },
  ]) {
    assert.equal(isFor(filter, "w1"), true, JSON.stringify(filter));
  }
  for (const filter of [
    { "input.watch_id": { $eq: "w2" } },
    { "input.watch_id": { $in: ["w2"] } },
    { $and: [{ "output.watch_id": { $eq: "w2" } }] },
    { $or: [{ "input.watch_id": "w2" }, { "input.watch_id": "w3" }] },
    { "input.watch_id": { $ne: "w1" } },
    { "input.watch_id": { $nin: ["w1"] } },
    { "input.watch_id": { $prefix: "pr-" } },
    { $not: { "input.watch_id": "w1" } },
    // These observe every watch, or all but some: nobody's chat in particular.
    {},
    { "input.final_event": { $eq: true } },
    { "input.watch_id": { $ne: "w2" } },
    { $or: [{ "input.watch_id": "w2" }, { "input.items": CLOSED }] },
    { $not: { "input.items": CLOSED } },
  ]) {
    assert.equal(isFor(filter, "w1"), false, JSON.stringify(filter));
  }
});

test("an observer that wants only one kind keeps the watch going", async () => {
  const at = setup();
  at.service.filter = {
    "input.items": CLOSED,
    "input.watch_id": { $eq: "w1" },
  };
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      yield* wait(65);
      assert.equal((yield* status()).status, "active");
    })
  );
});

test("an observer that leaves while the thing is read hears of it when it is back", async () => {
  let leaves = false;
  const at = setup({
    duringLook: () =>
      Effect.sync(() => {
        if (leaves) {
          at.service.observed = false;
        }
      }),
  });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      leaves = true;
      at.service.change({ column: "doing" });
      yield* wait(3);
      assert.equal(at.service.told.length, 0);
      assert.deepEqual(kindsOf((yield* status()).untold), ["moved"]);
      leaves = false;
      at.service.observed = true;
      yield* wait(2);
      assert.deepEqual(kindsTold(at), [["moved"]]);
    })
  );
});

test("news and the end wait for an observer also past expires_at", async () => {
  const at = setup();
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin("w1", 5);
      yield* wait(2);
      at.service.observed = false;
      yield* wait(1);
      at.service.change({ column: "doing" });
      yield* wait(4);
      assert.equal(at.service.told.length, 0);
      at.service.observed = true;
      yield* wait(2);
      assert.deepEqual(kindsTold(at), [["moved"]]);
      assert.equal(at.service.told[0]?.stopped_because, "expired");
      assert.equal(at.service.told[0]?.final_event, true);
    })
  );
});

test("a change is news although the service's change time stands still", async () => {
  const at = setup();
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      at.service.change({ column: "doing" });
      at.service.version = 1;
      yield* wait(3);
      at.service.change({ column: "review" });
      at.service.version = 1;
      yield* wait(3);
      assert.deepEqual(
        at.service.told.map(({ event_id }) => event_id),
        ["w1/2/1", "w1/4/1"]
      );
    })
  );
});

test("unwatch while the thing is read keeps the event back", async () => {
  let stopping = false;
  const at = setup({
    duringLook: () =>
      stopping
        ? call(card.unwatch, { watch_id: "w1" }).pipe(
            Effect.orDie,
            Effect.asVoid
          )
        : Effect.void,
  });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      stopping = true;
      at.service.change({ column: "doing" });
      yield* wait(4);
      assert.equal(at.service.told.length, 0);
      assert.equal((yield* status()).stopped_because, "unwatched");
    })
  );
});

test("an event whose answer was lost comes again as it was, and what follows is another", async () => {
  let losing = true;
  const at = setup({ loseAnswer: () => losing });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      at.service.change({ column: "doing" });
      while (at.service.told.length === 0) {
        yield* TestClock.adjust("15 seconds");
        yield* wait(0.25);
      }
      losing = false;
      at.service.change({ comments: 1 });
      yield* wait(4);
      const told = at.service.told.map(
        ({ event_id, items }) =>
          `${event_id} ${items.map((item) => `${item.event_id} ${item.kind}`).join(" ")}`
      );
      assert.ok(told.length > 2);
      assert.deepEqual(
        [...new Set(told)],
        ["w1/2/2 w1/1/2 moved", "w1/4/3 w1/3/3 commented"]
      );
    })
  );
});

test("time the machine slept is not time without an observer", async () => {
  const there = attendance(card.onEvent, 15_000);
  await run(
    setup(),
    Effect.gen(function* body() {
      const nobody = "w9";
      yield* there.noteObserved(nobody, 0);
      yield* there.noteObserved(nobody, 15_000);
      yield* there.noteObserved(nobody, 9 * 60 * 60 * 1000);
      assert.equal(there.awayMs(nobody), 45_000);
    })
  );
});

test("watching again does not start the count of events that lead nowhere afresh", async () => {
  const at = setup({ limits: { quiet: 3 } });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      for (let comments = 1; comments <= 3; comments += 1) {
        at.service.change({ comments });
        yield* wait(2);
        if (comments < 3) {
          yield* begin();
        }
      }
      assert.equal((yield* status()).stopped_because, "no_progress");
    })
  );
});

test("a record with a field this version does not know can still be written and stopped", async () => {
  const state = memoryState();
  const at = setup({ state });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      const written = yield* stored("w1");
      yield* call(stateSet, {
        key: "w1",
        scope: SCOPE,
        value: { ...asObject(written), from_a_newer_version: true },
      });
      at.service.change({ column: "doing" });
      yield* wait(5);
      assert.equal(at.service.told.length, 1);
      const stopped = yield* call(card.unwatch, { watch_id: "w1" });
      assert.equal(stopped.stopped_because, "unwatched");
    })
  );
});

test("a record this version cannot read gives way to a new watch", async () => {
  const at = setup();
  await run(
    at,
    Effect.gen(function* body() {
      yield* call(stateSet, { key: "w1", scope: SCOPE, value: { old: true } });
      assert.equal((yield* begin()).status, "active");
    })
  );
});

test("an event nobody takes does not keep a watch alive whose chat is gone", async () => {
  let refused = 0;
  let isRefusing = false;
  const at = setup({
    limits: { unobservedMs: 5 * 60_000 },
    refuseRaise: () => {
      refused += isRefusing ? 1 : 0;
      return isRefusing;
    },
  });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin("w1", 20);
      isRefusing = true;
      at.service.change({ column: "doing" });
      yield* wait(1.5);
      assert.ok(refused > 0);
      at.service.observed = false;
      yield* wait(8);
      assert.equal((yield* status()).stopped_because, "no_observer");
      const tries = refused;
      yield* wait(3);
      assert.equal(refused, tries);
    })
  );
});

/** How many events a chat gets of one change whose raise is refused eight times. */
const toldAfterRefusals = async (refusedAs: string) => {
  let left = 0;
  const at = setup({
    refuseRaise: () => {
      left -= 1;
      return left >= 0;
    },
    refusedAs,
  });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin("w1", 60);
      left = 8;
      at.service.change({ column: "doing" });
      yield* wait(30);
    })
  );
  return at.service.told.length;
};

test("an event that never landed stays owed however often; one that may have is given up", async () => {
  assert.equal(await toldAfterRefusals("function_not_found"), 1);
  assert.equal(await toldAfterRefusals("caller_unanswered"), 1);
  assert.equal(await toldAfterRefusals("TIMEOUT"), 0);
});

test("a record of another version goes a week after its end, and is left alone until then", async () => {
  const at = setup();
  const week = 7 * 24 * 60 * 60 * 1000;
  await run(
    at,
    Effect.gen(function* body() {
      const old = (watchId: string, endedAt: number) =>
        call(stateSet, {
          key: watchId,
          scope: SCOPE,
          value: {
            ended_at: endedAt,
            expires_at: new Date(week).toISOString(),
            from_a_newer_version: true,
            watch_id: watchId,
          },
        });
      yield* old("gone", -week);
      yield* old("kept", 0);
      yield* wait(1);
      assert.equal((yield* stored("gone")) ?? null, null);
      assert.notEqual((yield* stored("kept")) ?? null, null);
    })
  );
});

test("short absences do not add up", async () => {
  const at = setup();
  const there = attendance(card.onEvent, 15_000);
  await run(
    at,
    Effect.gen(function* body() {
      for (const now of [0, 60_000, 120_000]) {
        at.service.observed = false;
        yield* there.noteObserved("w1", now);
        yield* there.noteObserved("w1", now + 15_000);
        assert.equal(there.awayMs("w1"), 15_000);
        at.service.observed = true;
        yield* there.noteObserved("w1", now + 30_000);
        assert.equal(there.awayMs("w1"), 0);
        assert.equal(there.isBack("w1"), true);
      }
    })
  );
});

test("an observer of every watch does not take a chat's news", async () => {
  const at = setup();
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      // The chat's own observer is gone, and somebody who observes everything is still there.
      const own = at.service.filter;
      at.service.filter = {};
      at.service.change({ column: "doing" });
      yield* wait(3);
      assert.equal(at.service.told.length, 0);
      at.service.filter = own;
      yield* wait(2);
      assert.deepEqual(kindsTold(at), [["moved"]]);
    })
  );
});

test("news that was taken back and comes again is told again", async () => {
  // Only `ready` is news here: going back to anything else is not.
  const at = setup({
    news: ({ column }) => (column === "ready" ? ["ready"] : []),
  });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin();
      for (const column of ["ready", "doing", "ready"]) {
        at.service.change({ column });
        yield* wait(3);
      }
      assert.deepEqual(kindsTold(at), [["ready"], ["ready"]]);
    })
  );
});
