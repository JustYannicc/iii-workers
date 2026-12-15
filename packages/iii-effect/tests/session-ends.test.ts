// The end of a session under pressure: touches that arrive while the lane ends it, a store that
// refuses the delete after the emit, a full global cap, and a compare-and-set that keeps missing.
import assert from "node:assert/strict";

import {
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  PubSub,
  Scope,
  Stream,
} from "effect";
import type { Context } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { test } from "vitest";

import {
  CallFailed,
  defineSession,
  memoryState,
  testLayer,
} from "../src/index.ts";
import type { IIIWorker } from "../src/index.ts";
import {
  MAX_PENDING,
  MAX_QUEUED,
  keepSessions,
} from "../src/session-keeper.ts";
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

const isDelete = (made: StoreCall) => made.functionId === "state::delete";

/** "hi" (1 token), then `during` while the idle end is held up at `held`, then "bye". */
const raceIdleEnd = async (
  held: (made: StoreCall) => boolean,
  during: (worker: Context.Context<IIIWorker>) => Effect.Effect<void, unknown>
) => {
  const state = memoryState();
  const events: WideEvent[] = [];
  const board = switchboard();
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* idleRace() {
        const worker = yield* Layer.build(
          sessionWorker({ board, events, session: chat, state })
        );
        yield* say(worker, "c1", "hi", { tokens: 1 });
        board.holdFor = once(held, "10 seconds");
        yield* advance(62);
        yield* during(worker);
        yield* advance(15);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  return { events, state };
};

const told = (events: readonly WideEvent[]) =>
  turnsIn(events).map((event) => at(event, "session.chat.id"));

const touchDuringIdleEnd = (held: (made: StoreCall) => boolean) => async () => {
  const { events, state } = await raceIdleEnd(held, (worker) =>
    Effect.gen(function* backAndBye() {
      yield* say(worker, "c1", "back", { tokens: 5 });
      yield* advance(15);
      yield* say(worker, "c1", "bye", { end: true });
    })
  );
  const [first, second, ...rest] = sessionsIn(events);
  assert.equal(rest.length, 0);
  assert.equal(at(first, "session.end"), "idle");
  assert.equal(at(first, "session.touches"), 2);
  assert.deepEqual(at(first, "usage"), { tokens: 1, turns: 1 });
  assert.equal(at(second, "session.end"), "closed");
  assert.equal(at(second, "session.continues"), at(first, "session.id"));
  assert.equal(at(second, "session.touches"), 3);
  assert.equal(at(second, "chat.last"), "bye");
  assert.deepEqual(at(second, "usage"), { tokens: 5, turns: 1 });
  // Each invocation was told the session its touches went to.
  assert.deepEqual(told(events), [
    at(first, "session.id"),
    at(second, "session.id"),
    at(second, "session.id"),
  ]);
  assert.deepEqual(storedKeys(state), []);
};

test(
  "a touch during an idle end (its swap to closing) opens a new session that continues it",
  touchDuringIdleEnd((made) => isSwap(made, "closing"))
);
test(
  "a touch during an idle end (the delete after its emit) opens a new session that continues it",
  touchDuringIdleEnd(isDelete)
);

test("a close during an idle end is emitted with its fields and amounts", async () => {
  const { events, state } = await raceIdleEnd(
    (made) => isSwap(made, "closing"),
    (worker) => say(worker, "c1", "bye", { end: true, tokens: 7 })
  );
  const [first, second, ...rest] = sessionsIn(events);
  assert.equal(rest.length, 0);
  assert.equal(at(first, "chat.last"), "hi");
  assert.equal(at(second, "session.continues"), at(first, "session.id"));
  assert.equal(at(second, "session.end"), "closed");
  assert.equal(at(second, "chat.last"), "bye");
  assert.deepEqual(at(second, "usage"), { tokens: 7, turns: 1 });
  assert.deepEqual(told(events), [
    at(first, "session.id"),
    at(second, "session.id"),
  ]);
  assert.deepEqual(storedKeys(state), []);
});

const refusedDelete = (code: string) => async () => {
  const state = memoryState();
  const events: WideEvent[] = [];
  const board = switchboard();
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* deleteRefused() {
        const worker = yield* Layer.build(
          sessionWorker({ board, events, session: chat, state })
        );
        board.refuse = once(isDelete, code);
        yield* say(worker, "c1", "first", { end: true });
        yield* advance(2);
        yield* say(worker, "c1", "second");
        yield* advance(5);
        yield* say(worker, "c1", "second done", { end: true });
        yield* advance(5);
        yield* say(worker, "c2", "other", { end: true });
        yield* advance(5);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  const sessions = sessionsIn(events);
  assert.deepEqual(
    sessions.map((event) => [at(event, "session.key"), at(event, "chat.last")]),
    [
      ["c1", "first"],
      ["c1", "second done"],
      ["c2", "other"],
    ]
  );
  assert.equal(
    at(sessions[1], "session.continues"),
    at(sessions[0], "session.id")
  );
  assert.equal(at(sessions[1], "session.touches"), 2);
  const reports = events.filter(
    (event) => event.action === "iii-effect::session"
  );
  assert.equal(reports.length, 1);
  // Reported by its kind alone: a failure's message stays out of traces and events.
  assert.equal(String(at(reports[0], "error.message")), "SessionWriteDropped");
  assert.deepEqual(storedKeys(state), []);
};

test(
  "a delete refused (invocation_failed) after an emit is reported, and the key goes on",
  refusedDelete("invocation_failed")
);
test(
  "a delete refused (FORBIDDEN) after an emit is reported, and the key goes on",
  refusedDelete("FORBIDDEN")
);

test("a closing record whose delete was refused is removed by the next sweep, not emitted again", async () => {
  const state = memoryState();
  const events: WideEvent[] = [];
  const board = switchboard();
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* sweptLater() {
        const reconnected = yield* PubSub.unbounded<undefined>();
        const worker = yield* Layer.build(
          sessionWorker({
            board,
            events,
            reconnects: Stream.fromPubSub(reconnected),
            session: chat,
            state,
          })
        );
        board.refuse = once(isDelete, "FORBIDDEN");
        yield* say(worker, "c1", "only", { end: true });
        yield* advance(2);
        assert.deepEqual(storedKeys(state), ["c1"]);
        yield* PubSub.publish(reconnected, undefined);
        yield* advance(2);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  assert.equal(sessionsIn(events).length, 1);
  assert.deepEqual(storedKeys(state), []);
});

test("a touch refused by the global cap leaves nothing behind for its key", async () => {
  const keys = MAX_PENDING / MAX_QUEUED;
  const away = new CallFailed({
    code: "TIMEOUT",
    functionId: "state",
    message: "away",
  });
  const sizes = await Effect.runPromise(
    Effect.gen(function* fullCap() {
      const scope = yield* Scope.make();
      const sessions = yield* keepSessions({
        idle: Duration.minutes(1),
        name: "chat",
      }).pipe(Scope.provide(scope));
      for (let key = 0; key < keys; key += 1) {
        for (let n = 0; n < MAX_QUEUED; n += 1) {
          yield* sessions.touch(`k${key}`, {}, {}, false);
        }
      }
      const before = sessions.known();
      const refused = yield* sessions.touch("fresh", {}, {}, false);
      assert.equal(refused.dropped, true);
      const after = sessions.known();
      // The stop waits for the lanes on the test clock.
      const stopping = yield* Effect.forkChild(Scope.close(scope, Exit.void));
      yield* advance(3);
      yield* Fiber.join(stopping);
      return { after, before };
    }).pipe(
      Effect.provide(
        testLayer({
          intercept: (made, proceed) =>
            made.functionId.startsWith("state::") ? Effect.fail(away) : proceed,
        }).pipe(Layer.provideMerge(TestClock.layer()))
      )
    )
  );
  assert.equal(sizes.before, keys);
  assert.equal(sizes.after, keys);
});

// Without the backoff the lane spins and this test times out.
test(
  "a compare-and-set that keeps missing is retried with a backoff",
  { timeout: 30_000 },
  async () => {
    const state = memoryState();
    const events: WideEvent[] = [];
    const board = switchboard();
    const swaps = () =>
      board.calls.filter((id) => id === "state::compare-and-set").length;
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* keepsMissing() {
          const worker = yield* Layer.build(
            sessionWorker({ board, events, session: chat, state })
          );
          board.miss = () => true;
          yield* say(worker, "c1", "hi");
          yield* advance(10);
          // 10 ms doubling to 1 s: about 15 tries in 10 seconds, not one per tick of the loop.
          assert.ok(swaps() < 40, `${swaps()} compare-and-sets in 10 seconds`);
          board.miss = undefined;
          yield* advance(2);
          yield* say(worker, "c1", "bye", { end: true });
          yield* settle;
        })
      ).pipe(Effect.provide(TestClock.layer()))
    );
    const [session] = sessionsIn(events);
    assert.equal(at(session, "session.touches"), 2);
    assert.deepEqual(storedKeys(state), []);
  }
);
