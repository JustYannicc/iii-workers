// Nothing stays stored for ever: an expiry or a write that fails while the state worker is away
// is tried again, and sessions no timer follows (another copy stopped, a restart while the store
// was away) are found by the sweep at start, on reconnect and on a schedule.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Exit, Layer, PubSub, Scope, Stream } from "effect";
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

const chat = defineSession({ idle: "1 minute", name: "chat" });

const say = (
  worker: Context.Context<IIIWorker>,
  chatId: string,
  text: string,
  end = false
) =>
  call(turn, { chat: chatId, end, text }).pipe(Effect.provideContext(worker));

const advance = (seconds: number, step = 1) =>
  Effect.gen(function* advanceClock() {
    for (let passed = 0; passed < seconds; passed += step) {
      yield* TestClock.adjust(`${step} seconds`);
      yield* settle;
    }
  });

const count = (calls: readonly string[], id: string) =>
  calls.filter((made) => made === id).length;

await test("an expiry that falls while the state worker is away is emitted once it is back", async () => {
  // Half an hour idle: the next sweep is half an hour away, so only the retry can emit it.
  const slow = defineSession({ idle: "30 minutes", name: "chat" });
  const state = memoryState();
  const events: WideEvent[] = [];
  const board = switchboard();
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* outage() {
        const worker = yield* Layer.build(
          copy({ board, events, session: slow, state })
        );
        yield* say(worker, "c1", "hi");
        board.away = true;
        yield* advance(31 * 60, 30);
        assert.equal(sessionsIn(events).length, 0);
        board.away = false;
        yield* advance(90, 5);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  const sessions = sessionsIn(events);
  assert.equal(sessions.length, 1);
  assert.equal(at(sessions[0], "session.end"), "idle");
  assert.deepEqual(storedKeys(state), []);
});

await test("a close made while the state worker is away keeps its fields and is emitted later", async () => {
  const state = memoryState();
  const events: WideEvent[] = [];
  const board = switchboard();
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* closeInOutage() {
        const worker = yield* Layer.build(
          copy({ board, events, session: chat, state })
        );
        yield* say(worker, "c1", "hi");
        board.away = true;
        yield* say(worker, "c1", "bye", true);
        const [, closing] = turnsIn(events);
        assert.match(String(at(closing, "session.chat.error")), /away/u);
        board.away = false;
        yield* advance(10);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  const sessions = sessionsIn(events);
  assert.equal(sessions.length, 1);
  assert.equal(at(sessions[0], "session.end"), "closed");
  assert.equal(at(sessions[0], "session.touches"), 2);
  assert.deepEqual(at(sessions[0], "chat"), { last: "bye" });
  assert.deepEqual(storedKeys(state), []);
});

await test("a copy still running emits the sessions a stopped copy left open", async () => {
  const state = memoryState();
  const events: WideEvent[] = [];
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* survivor() {
        yield* Layer.build(copy({ events, session: chat, state }));
        yield* settle;
        const scope = yield* Scope.make();
        const leaving = yield* Layer.buildWithScope(
          copy({ events, session: chat, state }),
          scope
        );
        yield* say(leaving, "c1", "hi");
        yield* Scope.close(scope, Exit.void);
        yield* advance(150, 5);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  assert.equal(sessionsIn(events).length, 1);
  assert.deepEqual(storedKeys(state), []);
});

await test("a worker that starts while the state worker is away resumes stored sessions once it is back", async () => {
  const state = memoryState();
  const events: WideEvent[] = [];
  const board = switchboard();
  await Effect.runPromise(
    Effect.gen(function* restartInOutage() {
      // An earlier process left a session open.
      yield* Effect.scoped(
        Effect.gen(function* earlier() {
          const worker = yield* Layer.build(
            copy({ events, session: chat, state })
          );
          yield* say(worker, "c1", "hi");
        })
      );
      board.away = true;
      yield* Effect.scoped(
        Effect.gen(function* later() {
          yield* Layer.build(copy({ board, events, session: chat, state }));
          yield* advance(30);
          board.away = false;
          yield* advance(120, 5);
        })
      );
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.equal(sessionsIn(events).length, 1);
  assert.deepEqual(storedKeys(state), []);
});

await test("a reconnect lists the store again, a key at a time, never every value at once", async () => {
  const state = memoryState();
  const events: WideEvent[] = [];
  const board = switchboard();
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* reconnect() {
        const reconnected = yield* PubSub.unbounded<undefined>();
        const worker = yield* Layer.build(
          copy({
            board,
            events,
            reconnects: Stream.fromPubSub(reconnected),
            session: chat,
            state,
          })
        );
        yield* say(worker, "c1", "hi");
        yield* say(worker, "c2", "hi");
        yield* settle;
        const before = count(board.calls, "state::list_keys");
        yield* PubSub.publish(reconnected, undefined);
        yield* settle;
        assert.equal(count(board.calls, "state::list_keys"), before + 1);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  assert.equal(count(board.calls, "state::list"), 0);
});

await test("maxOpen caps the timers of resumed sessions too; the sweep emits the rest", async () => {
  const two = defineSession({ idle: "30 minutes", maxOpen: 2, name: "chat" });
  const long = defineSession({ idle: "30 minutes", name: "chat" });
  const state = memoryState();
  const events: WideEvent[] = [];
  await Effect.runPromise(
    Effect.gen(function* resumeMany() {
      yield* Effect.scoped(
        Effect.gen(function* earlier() {
          const worker = yield* Layer.build(
            copy({ events, session: long, state })
          );
          for (const key of ["c1", "c2", "c3", "c4", "c5"]) {
            yield* say(worker, key, "hi");
          }
        })
      );
      yield* advance(600, 60);
      yield* Effect.scoped(
        Effect.gen(function* later() {
          yield* Layer.build(copy({ events, session: two, state }));
          yield* settle;
          // Two timers fire at 30 minutes; the sweep at 40 finds the other three.
          yield* advance(21 * 60, 60);
          assert.equal(sessionsIn(events).length, 2);
          yield* advance(10 * 60, 60);
          assert.equal(sessionsIn(events).length, 5);
        })
      );
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.deepEqual(storedKeys(state), []);
});
