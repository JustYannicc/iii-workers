// Sessions shared by copies of a worker: an idle timer on one copy while the other writes, a copy
// that dies while closing, a touch that arrives during a close, running totals from both.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Exit, Fiber, Layer, Scope } from "effect";
import type { Context } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";

import { call, defineSession, memoryState } from "../src/index.ts";
import type { IIIWorker } from "../src/index.ts";
import {
  at,
  copy,
  sessionsIn,
  settle,
  storedKeys,
  switchboard,
  turn,
  turnsIn,
} from "./sessions.ts";
import type { StoreCall } from "./sessions.ts";

const chat = defineSession({ idle: "1 minute", name: "chat" });

const say = (
  worker: Context.Context<IIIWorker>,
  chatId: string,
  text: string,
  end = false
) =>
  call(turn, { chat: chatId, end, text }).pipe(Effect.provideContext(worker));

/** Advance the test clock in steps, letting what wakes up run. */
const advance = (seconds: number, step = 1) =>
  Effect.gen(function* advanceClock() {
    for (let passed = 0; passed < seconds; passed += step) {
      yield* TestClock.adjust(`${step} seconds`);
      yield* settle;
    }
  });

const valueOf = (storeCall: StoreCall) => at(storeCall.payload, "value.phase");
const isClaim = (storeCall: StoreCall) =>
  storeCall.functionId === "state::compare-and-set" &&
  valueOf(storeCall) === "closing";

const idsOf = (events: readonly WideEvent[]) =>
  new Set(turnsIn(events).map((event) => at(event, "session.chat.id")));

await test("an idle timer firing on one copy while the other writes loses nothing", async () => {
  const state = memoryState();
  const a: WideEvent[] = [];
  const b: WideEvent[] = [];
  const boardA = switchboard();
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* twoCopies() {
        const copyA = yield* Layer.build(
          copy({ board: boardA, events: a, session: chat, state })
        );
        const copyB = yield* Layer.build(
          copy({ events: b, session: chat, state })
        );
        yield* say(copyA, "c1", "a0");
        // From here A's store answers come late, so B's writes land between A's reads and writes.
        boardA.answerAfter = () => "1 second";
        for (let turnNumber = 1; turnNumber <= 6; turnNumber += 1) {
          yield* advance(20, 5);
          yield* say(copyB, "c1", `b${turnNumber}`);
        }
        yield* advance(20, 5);
        yield* say(copyB, "c1", "end", true);
        yield* advance(600, 30);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  const sessions = sessionsIn([...a, ...b]);
  assert.equal(sessions.length, 1);
  assert.equal(at(sessions[0], "session.end"), "closed");
  assert.equal(at(sessions[0], "session.touches"), 8);
  assert.equal(idsOf([...a, ...b]).size, 1);
  assert.deepEqual(storedKeys(state), []);
});

await test("a close claimed by a copy that died before emitting is emitted by another copy", async () => {
  const state = memoryState();
  const a: WideEvent[] = [];
  const b: WideEvent[] = [];
  const boardA = switchboard();
  await Effect.runPromise(
    Effect.gen(function* deadCloser() {
      const scopeA = yield* Scope.make();
      const copyA = yield* Layer.buildWithScope(
        copy({ board: boardA, events: a, session: chat, state }),
        scopeA
      );
      yield* say(copyA, "c1", "a0");
      // A's claim is stored, but A never hears so, and stops before it could emit.
      boardA.loseAnswer = isClaim;
      yield* advance(61);
      yield* Scope.close(scopeA, Exit.void);
      assert.equal(sessionsIn([...a, ...b]).length, 0);
      yield* Effect.scoped(
        Effect.gen(function* survivor() {
          yield* Layer.build(copy({ events: b, session: chat, state }));
          yield* advance(90, 5);
        })
      );
    }).pipe(Effect.provide(TestClock.layer()))
  );
  const sessions = sessionsIn([...a, ...b]);
  assert.equal(sessions.length, 1);
  assert.equal(at(sessions[0], "session.end"), "idle");
  assert.deepEqual(at(sessions[0], "chat"), { last: "a0" });
  assert.deepEqual(storedKeys(state), []);
});

await test("a touch that arrives while the session is being closed starts a continuation", async () => {
  const state = memoryState();
  const a: WideEvent[] = [];
  const b: WideEvent[] = [];
  const boardA = switchboard();
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* lateTouch() {
        const copyA = yield* Layer.build(
          copy({ board: boardA, events: a, session: chat, state })
        );
        const copyB = yield* Layer.build(
          copy({ events: b, session: chat, state })
        );
        yield* say(copyA, "c1", "a0");
        // A claims the idle session, then takes two seconds to hear back.
        boardA.answerAfter = (storeCall) =>
          isClaim(storeCall) ? "2 seconds" : undefined;
        yield* advance(60);
        const late = yield* Effect.forkChild(say(copyB, "c1", "b1"));
        yield* advance(5);
        yield* Fiber.join(late);
        yield* say(copyB, "c1", "end", true);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  const sessions = sessionsIn([...a, ...b]);
  assert.deepEqual(
    sessions.map((event) => [
      at(event, "session.end"),
      at(event, "session.touches"),
    ]),
    [
      ["idle", 1],
      ["closed", 2],
    ]
  );
  assert.equal(
    at(sessions[1], "session.continues"),
    at(sessions[0], "session.id")
  );
  // evlog's drain is the process's: every copy's events land in the last one built. The last
  // two turns are B's, both in the continuation.
  for (const event of turnsIn([...a, ...b]).slice(-2)) {
    assert.equal(at(event, "session.chat.id"), at(sessions[1], "session.id"));
  }
  assert.deepEqual(storedKeys(state), []);
});

await test("stopping a copy in the middle of a close neither loses nor repeats the session", async () => {
  const state = memoryState();
  const events: WideEvent[] = [];
  const board = switchboard();
  await Effect.runPromise(
    Effect.gen(function* stopWhileClosing() {
      const scope = yield* Scope.make();
      const worker = yield* Layer.buildWithScope(
        copy({ board, events, session: chat, state }),
        scope
      );
      yield* say(worker, "c1", "a0");
      // Longer than the stop waits for writes to land: the close itself must hold the stop.
      board.answerAfter = (storeCall) =>
        isClaim(storeCall) ? "10 seconds" : undefined;
      yield* advance(61);
      // The claim is stored and its answer on the way: the stop waits for the close to finish.
      const stopping = yield* Effect.forkChild(Scope.close(scope, Exit.void));
      yield* advance(15);
      yield* Fiber.join(stopping);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.equal(sessionsIn(events).length, 1);
  assert.deepEqual(storedKeys(state), []);
});

await test("running totals from two copies writing at once add up exactly", async () => {
  const state = memoryState();
  const events: WideEvent[] = [];
  const boards = [switchboard(), switchboard()];
  for (const board of boards) {
    // Real time: every answer a little late, in a random order.
    board.answerAfter = () => `${Math.floor(Math.random() * 4)} millis`;
  }
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* concurrentTotals() {
        const workers = yield* Effect.all(
          boards.map((board) =>
            Layer.build(copy({ board, events, session: chat, state }))
          )
        );
        const turns = [];
        for (const [index, worker] of workers.entries()) {
          for (let n = 0; n < 25; n += 1) {
            turns.push(
              call(turn, {
                chat: "c1",
                text: `${index}-${n}`,
                tokens: index === 0 ? 3 : 5,
              }).pipe(Effect.provideContext(worker))
            );
          }
        }
        yield* Effect.all(turns, { concurrency: "unbounded", discard: true });
        const [first] = workers;
        if (first !== undefined) {
          yield* say(first, "c1", "end", true);
        }
      })
    )
  );
  const sessions = sessionsIn(events);
  assert.equal(sessions.length, 1);
  assert.deepEqual(at(sessions[0], "usage"), {
    tokens: 25 * 3 + 25 * 5,
    turns: 50,
  });
  // Each turn adds, then sets; the close is one more.
  assert.equal(at(sessions[0], "session.touches"), 101);
  assert.deepEqual(storedKeys(state), []);
});

await test("past maxOpen a copy drops a timer, not the session: the conversation stays whole", async () => {
  const small = defineSession({ idle: "1 minute", maxOpen: 1, name: "chat" });
  const state = memoryState();
  const a: WideEvent[] = [];
  const b: WideEvent[] = [];
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* overflow() {
        const copyA = yield* Layer.build(
          copy({ events: a, session: small, state })
        );
        const copyB = yield* Layer.build(
          copy({ events: b, session: chat, state })
        );
        yield* say(copyA, "c1", "a1");
        yield* say(copyA, "c2", "a2");
        yield* say(copyB, "c1", "b1");
        yield* say(copyB, "c1", "end", true);
        yield* advance(180, 10);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  const sessions = sessionsIn([...a, ...b]).map((event) => [
    at(event, "session.key"),
    at(event, "session.end"),
    at(event, "session.touches"),
  ]);
  assert.deepEqual(
    sessions.toSorted((x, y) => String(x[0]).localeCompare(String(y[0]))),
    [
      ["c1", "closed", 3],
      ["c2", "idle", 1],
    ]
  );
});
