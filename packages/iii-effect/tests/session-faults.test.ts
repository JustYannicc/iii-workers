// Store calls that go wrong between this process and iii's state worker: answers lost after the
// write was applied, calls applied late, refusals, values JSON cannot hold, a full queue, and a
// stop in the middle of a close. Each session still comes out once, with exact totals.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Exit, Fiber, Layer, Scope } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";

import { defineSession, memoryState } from "../src/index.ts";
import { MAX_QUEUED } from "../src/session-keeper.ts";
import {
  advance,
  at,
  isSwap,
  once,
  say,
  sessionWorker,
  sessionsIn,
  settle,
  storedKeys,
  switchboard,
  turnsIn,
} from "./sessions.ts";
import type { StoreCall } from "./sessions.ts";

const chat = defineSession({ idle: "1 minute", name: "chat" });

/** Every `n`th call `matching` (1-based), counted per switchboard. */
const every = (n: number, matching: (made: StoreCall) => boolean) => {
  let seen = 0;
  return (made: StoreCall) => {
    if (!matching(made)) {
      return false;
    }
    seen += 1;
    return seen % n === 0;
  };
};

const byKey = (events: readonly WideEvent[]) =>
  Object.fromEntries(
    sessionsIn(events).map((event) => [String(at(event, "session.key")), event])
  );

await test("a write whose answer was lost is applied once: totals and touch counts stay exact", async () => {
  const state = memoryState();
  const events: WideEvent[] = [];
  const board = switchboard();
  // Every other write lands, then its answer is lost.
  board.loseAnswer = every(2, (made) => isSwap(made));
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* lostAnswers() {
        const worker = yield* Layer.build(
          sessionWorker({ board, events, session: chat, state })
        );
        for (let n = 0; n < 5; n += 1) {
          yield* say(worker, "c1", `t${n}`, { tokens: 10 });
          yield* advance(1);
        }
        board.loseAnswer = undefined;
        yield* say(worker, "c1", "bye", { end: true });
        yield* settle;
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  const sessions = sessionsIn(events);
  assert.equal(sessions.length, 1);
  assert.deepEqual(at(sessions[0], "usage"), { tokens: 50, turns: 5 });
  assert.equal(at(sessions[0], "session.touches"), 11);
  assert.deepEqual(storedKeys(state), []);
});

await test("running totals stay exact under concurrent touches, lost answers and writes applied late", async () => {
  const state = memoryState();
  const events: WideEvent[] = [];
  const board = switchboard();
  board.loseAnswer = every(4, (made) => isSwap(made, "open"));
  const late = every(5, (made) => isSwap(made, "open"));
  // Held up for two seconds: later writes to the key land first.
  board.applyLate = (made) => (late(made) ? "2 seconds" : undefined);
  const keys = ["a", "b", "c"];
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* concurrentTotals() {
        const worker = yield* Layer.build(
          sessionWorker({ board, events, session: chat, state })
        );
        for (let round = 0; round < 10; round += 1) {
          yield* Effect.all(
            keys.flatMap((key) =>
              [1, 2, 3].map((n) =>
                say(worker, key, `${round}-${n}`, { tokens: n })
              )
            ),
            { concurrency: "unbounded", discard: true }
          );
          yield* advance(1);
        }
        yield* advance(5);
        board.loseAnswer = undefined;
        board.applyLate = undefined;
        for (const key of keys) {
          yield* say(worker, key, "end", { end: true });
        }
        yield* advance(5);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  const sessions = byKey(events);
  assert.deepEqual(Object.keys(sessions).toSorted(), keys);
  for (const key of keys) {
    assert.deepEqual(
      at(sessions[key], "usage"),
      { tokens: 60, turns: 30 },
      key
    );
    // Each turn adds, then sets; the close is one more.
    assert.equal(at(sessions[key], "session.touches"), 61, key);
  }
  assert.deepEqual(storedKeys(state), []);
});

await test("a close whose answer was lost emits one event and no continuation", async () => {
  const state = memoryState();
  const events: WideEvent[] = [];
  const board = switchboard();
  board.loseAnswer = (made) => isSwap(made, "closing");
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* lostClose() {
        const worker = yield* Layer.build(
          sessionWorker({ board, events, session: chat, state })
        );
        yield* say(worker, "c1", "hi");
        yield* say(worker, "c1", "again");
        yield* say(worker, "c1", "bye", { end: true });
        yield* advance(120, 5);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  const sessions = sessionsIn(events);
  assert.equal(sessions.length, 1);
  assert.equal(at(sessions[0], "session.touches"), 3);
  assert.deepEqual(storedKeys(state), []);
});

await test("fields JSON cannot hold are dropped at the touch and never block the key", async () => {
  const state = memoryState();
  const events: WideEvent[] = [];
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* unjson() {
        const worker = yield* Layer.build(
          sessionWorker({ events, session: chat, state })
        );
        yield* say(worker, "c1", "hi");
        yield* say(worker, "c1", "big", { tokens: 5, unjson: "bigint" });
        yield* say(worker, "c1", "loop", { unjson: "cycle" });
        yield* say(worker, "c1", "bye", { end: true });
        yield* settle;
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  const turns = turnsIn(events);
  assert.equal(at(turns[1], "session.chat.dropped"), true);
  assert.match(String(at(turns[1], "session.chat.error")), /not JSON/u);
  assert.match(String(at(turns[2], "session.chat.error")), /not JSON/u);
  const [session] = sessionsIn(events);
  assert.deepEqual(at(session, "chat"), { last: "bye" });
  assert.deepEqual(at(session, "usage"), { tokens: 5, turns: 1 });
  assert.equal(at(session, "session.dropped"), 2);
  assert.equal(at(session, "session.touches"), 5);
  assert.deepEqual(storedKeys(state), []);
});

await test("a write the store refuses is dropped and reported, and the key goes on", async () => {
  const state = memoryState();
  const events: WideEvent[] = [];
  const board = switchboard();
  // The store refuses any value holding "poison", every time.
  board.refuse = (made) =>
    isSwap(made) && JSON.stringify(made.payload).includes("poison")
      ? "FORBIDDEN"
      : undefined;
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* refused() {
        const worker = yield* Layer.build(
          sessionWorker({ board, events, session: chat, state })
        );
        yield* say(worker, "c1", "hi");
        yield* say(worker, "c1", "poison");
        yield* advance(1);
        yield* say(worker, "c1", "after");
        yield* say(worker, "c1", "bye", { end: true });
        yield* advance(5);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  const reports = events.filter(
    (event) => event.action === "iii-effect::session"
  );
  assert.equal(reports.length, 1);
  assert.equal(at(reports[0], "failure"), "SessionWriteDropped");
  assert.equal(at(reports[0], "session.key"), "c1");
  const [session] = sessionsIn(events);
  assert.deepEqual(at(session, "chat"), { last: "bye" });
  assert.equal(at(session, "session.touches"), 3);
  assert.deepEqual(storedKeys(state), []);
});

await test("past the queue bound a touch is refused and says so; the rest land", async () => {
  const state = memoryState();
  const events: WideEvent[] = [];
  const board = switchboard();
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* full() {
        const worker = yield* Layer.build(
          sessionWorker({ board, events, session: chat, state })
        );
        board.away = true;
        for (let n = 0; n <= MAX_QUEUED; n += 1) {
          yield* say(worker, "c1", `t${n}`);
        }
        const refused = turnsIn(events).at(-1);
        assert.equal(at(refused, "session.chat.dropped"), true);
        assert.match(
          String(at(refused, "session.chat.error")),
          /already wait/u
        );
        board.away = false;
        yield* advance(40, 5);
        yield* say(worker, "c1", "bye", { end: true });
        yield* advance(5);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  const [session] = sessionsIn(events);
  assert.equal(at(session, "session.touches"), MAX_QUEUED + 1);
});

await test("a delete whose answer was lost is never applied over the next session", async () => {
  const slow = defineSession({ idle: "30 minutes", name: "chat" });
  const state = memoryState();
  const events: WideEvent[] = [];
  const board = switchboard();
  // The first delete times out and reaches the store thirty seconds later.
  board.applyLate = once(
    (made) => made.functionId === "state::delete",
    "30 seconds"
  );
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* lateDelete() {
        const worker = yield* Layer.build(
          sessionWorker({ board, events, session: slow, state })
        );
        yield* say(worker, "c1", "first");
        yield* say(worker, "c1", "first done", { end: true });
        yield* advance(1);
        yield* say(worker, "c1", "second");
        yield* advance(5);
        yield* say(worker, "c1", "second more");
        yield* advance(120, 5);
        yield* say(worker, "c1", "second done", { end: true });
        yield* advance(5);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  const sessions = sessionsIn(events);
  assert.deepEqual(
    sessions.map((event) => [
      at(event, "chat.last"),
      at(event, "session.touches"),
    ]),
    [
      ["first done", 2],
      ["second done", 3],
    ]
  );
  // "second" came while "first" was being closed.
  assert.equal(
    at(sessions[1], "session.continues"),
    at(sessions[0], "session.id")
  );
  assert.deepEqual(storedKeys(state), []);
});

await test("a delete that never lands leaves the session emitted once; the next one replaces it", async () => {
  const slow = defineSession({ idle: "30 minutes", name: "chat" });
  const state = memoryState();
  const events: WideEvent[] = [];
  const board = switchboard();
  board.refuse = once((made) => made.functionId === "state::delete", "TIMEOUT");
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* lostDelete() {
        const worker = yield* Layer.build(
          sessionWorker({ board, events, session: slow, state })
        );
        yield* say(worker, "c1", "first", { end: true });
        yield* advance(1);
        yield* say(worker, "c1", "second");
        yield* advance(120, 5);
        yield* say(worker, "c1", "second done", { end: true });
        yield* advance(5);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  assert.deepEqual(
    sessionsIn(events).map((event) => [
      at(event, "chat.last"),
      at(event, "session.touches"),
    ]),
    [
      ["first", 1],
      ["second done", 2],
    ]
  );
  assert.deepEqual(storedKeys(state), []);
});

await test("a stop in the middle of a close neither loses nor repeats the session", async () => {
  const state = memoryState();
  const events: WideEvent[] = [];
  const board = switchboard();
  await Effect.runPromise(
    Effect.gen(function* stopWhileClosing() {
      const scope = yield* Scope.make();
      const worker = yield* Layer.buildWithScope(
        sessionWorker({ board, events, session: chat, state }),
        scope
      );
      yield* say(worker, "c1", "a0");
      // The delete reaches the store only after the stop's own wait for writes is over.
      board.holdFor = (made) =>
        made.functionId === "state::delete" ? "4 seconds" : undefined;
      yield* advance(61);
      const stopping = yield* Effect.forkChild(Scope.close(scope, Exit.void));
      yield* advance(10);
      yield* Fiber.join(stopping);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.equal(sessionsIn(events).length, 1);
  assert.deepEqual(storedKeys(state), []);
});
