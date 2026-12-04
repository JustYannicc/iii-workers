// A session: one wide event for a unit that spans several invocations, kept in iii's state
// worker (here its in-memory twin) so a restart or a second copy continues it.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Cause, Effect, Layer, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";

import {
  CallFailed,
  call,
  defineFunction,
  defineSession,
  implement,
  memoryState,
  serve,
  testLayer,
} from "../src/index.ts";
import type { MemoryState } from "../src/index.ts";
import { MAX_SESSION_BYTES } from "../src/session-record.ts";
import { stateGet } from "../src/state.ts";
import { at } from "./events.ts";

const thread = defineSession({ idle: "30 minutes", name: "thread" });

const reply = defineFunction({
  description: "Replies in a thread.",
  id: "test::reply",
  input: Schema.Struct({
    end: Schema.Boolean,
    text: Schema.String,
    thread: Schema.String,
  }),
  output: Schema.Struct({}),
});

const replyLive = implement(reply, (input) =>
  Effect.gen(function* replyHandler() {
    const fields = { thread: { lastText: input.text } };
    yield* input.end
      ? thread.close(input.thread, fields)
      : thread.set(input.thread, fields);
    return {};
  })
);

/** A worker serving test::reply, its sessions in `state`, its events into `events`. */
const worker = (events: WideEvent[], state: MemoryState = memoryState()) =>
  serve(replyLive).pipe(
    Layer.provide(thread.layer),
    Layer.provideMerge(
      testLayer({
        name: "signalbox-test",
        onEvent: (event) => {
          events.push(event);
        },
        state,
      })
    )
  );

const say = (threadId: string, text: string, end = false) =>
  call(reply, { end, text, thread: threadId });

const sessionsIn = (events: readonly WideEvent[]) =>
  events.filter((event) => event.action === "thread");
const repliesIn = (events: readonly WideEvent[], key: string) =>
  events.filter(
    (event) =>
      event.action === "test::reply" && at(event, "session.thread.key") === key
  );

await test("invocations under one key build one session event, linked both ways by trace id", async () => {
  const events: WideEvent[] = [];
  await Effect.runPromise(
    Effect.gen(function* conversation() {
      yield* say("t1", "hi");
      yield* say("t2", "other thread");
      yield* say("t1", "how are you");
      yield* say("t1", "bye", true);
    }).pipe(Effect.provide(worker(events)))
  );
  // t2 is still open: it stays stored for the next process, not emitted at shutdown.
  const sessions = sessionsIn(events);
  assert.deepEqual(
    sessions.map((event) => at(event, "session.key")),
    ["t1"]
  );
  const [t1] = sessions;
  assert.equal(at(t1, "session.end"), "closed");
  assert.equal(at(t1, "session.touches"), 3);
  assert.equal(at(t1, "iii.worker"), "signalbox-test");
  assert.deepEqual(at(t1, "thread"), { lastText: "bye" });
  const traces = at(t1, "session.traces");
  const invocations = at(t1, "session.invocations");
  assert.ok(Array.isArray(traces) && Array.isArray(invocations));
  const replies = repliesIn(events, "t1");
  assert.equal(replies.length, 3);
  for (const event of replies) {
    assert.equal(at(event, "session.thread.id"), at(t1, "session.id"));
    // The reply names the session's trace; the session lists the reply's.
    assert.equal(at(event, "session.thread.trace"), t1?.traceId);
    assert.ok(traces.includes(event.traceId));
    assert.ok(invocations.includes(at(event, "iii.invocation")));
  }
});

await test("a restart continues the session under the same id", async () => {
  const state = memoryState();
  const before: WideEvent[] = [];
  await Effect.runPromise(
    Effect.gen(function* firstProcess() {
      yield* say("t1", "hi");
      yield* say("t1", "still here");
    }).pipe(Effect.provide(worker(before, state)))
  );
  assert.equal(sessionsIn(before).length, 0);
  const after: WideEvent[] = [];
  await Effect.runPromise(
    say("t1", "bye", true).pipe(Effect.provide(worker(after, state)))
  );
  const [session] = sessionsIn(after);
  assert.equal(at(session, "session.touches"), 3);
  assert.equal(
    at(session, "session.id"),
    at(repliesIn(before, "t1")[0], "session.thread.id")
  );
  const traces = at(session, "session.traces");
  assert.ok(Array.isArray(traces));
  assert.equal(traces.length, 3);
});

await test("two copies of a worker share one session; neither loses a write", async () => {
  const state = memoryState();
  const a: WideEvent[] = [];
  const b: WideEvent[] = [];
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* twoCopies() {
        const copyA = yield* Layer.build(worker(a, state));
        const copyB = yield* Layer.build(worker(b, state));
        const from = (copy: typeof copyA) => (text: string) =>
          say("t1", text).pipe(Effect.provideContext(copy));
        // Each copy writes on top of what the other wrote since its own last write.
        for (const text of ["a1", "b1", "a2", "b2"]) {
          yield* from(text.startsWith("a") ? copyA : copyB)(text);
        }
        yield* Effect.all([from(copyA)("a3"), from(copyB)("b3")], {
          concurrency: "unbounded",
        });
        yield* say("t1", "end", true).pipe(Effect.provideContext(copyA));
      })
    )
  );
  const sessions = [...sessionsIn(a), ...sessionsIn(b)];
  assert.equal(sessions.length, 1);
  assert.equal(at(sessions[0], "session.touches"), 7);
  const ids = new Set(
    [...a, ...b]
      .filter((event) => event.action === "test::reply")
      .map((event) => at(event, "session.thread.id"))
  );
  assert.equal(ids.size, 1);
});

await test("a session nobody touches for the idle time is emitted, also by a later process", async () => {
  const state = memoryState();
  const events: WideEvent[] = [];
  await Effect.runPromise(
    Effect.gen(function* idleThread() {
      yield* say("t1", "hi");
      yield* TestClock.adjust("29 minutes");
      yield* say("t1", "still here");
      yield* TestClock.adjust("29 minutes");
      assert.equal(sessionsIn(events).length, 0);
      yield* TestClock.adjust("2 minutes");
      const [session] = sessionsIn(events);
      assert.equal(at(session, "session.end"), "idle");
      assert.equal(at(session, "session.touches"), 2);
      // The next message opens a new session under the same key.
      yield* say("t1", "back again");
    }).pipe(
      Effect.provide(
        worker(events, state).pipe(Layer.provideMerge(TestClock.layer()))
      )
    )
  );
  assert.equal(sessionsIn(events).length, 1);
  // A new process (its clock where the first one stopped, at 60 minutes) finds "back again"
  // open and emits it once it has been idle long enough.
  const later: WideEvent[] = [];
  const clock = Layer.effectDiscard(TestClock.setTime(60 * 60 * 1000)).pipe(
    Layer.provideMerge(TestClock.layer())
  );
  await Effect.runPromise(
    Effect.gen(function* laterProcess() {
      yield* TestClock.adjust("29 minutes");
      assert.equal(sessionsIn(later).length, 0);
      yield* TestClock.adjust("2 minutes");
    }).pipe(
      Effect.provide(worker(later, state).pipe(Layer.provideMerge(clock)))
    )
  );
  const resumed = sessionsIn(later);
  assert.equal(resumed.length, 1);
  assert.equal(at(resumed[0], "session.end"), "idle");
  assert.deepEqual(at(resumed[0], "thread"), { lastText: "back again" });
});

await test("fields that would pass the size cap are not stored, and the invocation is told", async () => {
  const events: WideEvent[] = [];
  const big = "x".repeat(MAX_SESSION_BYTES);
  await Effect.runPromise(
    Effect.gen(function* tooBig() {
      yield* say("t1", "small");
      yield* say("t1", big);
      yield* say("t1", "bye", true);
    }).pipe(Effect.provide(worker(events)))
  );
  const [session] = sessionsIn(events);
  assert.equal(at(session, "session.dropped"), 1);
  assert.equal(at(session, "session.touches"), 3);
  const replies = repliesIn(events, "t1");
  assert.equal(at(replies[1], "session.thread.dropped"), true);
  assert.equal(at(replies[0], "session.thread.dropped"), undefined);
});

/** A state worker whose disk is full. */
const broken: MemoryState = (functionId, payload) => {
  if (functionId.startsWith("state::")) {
    throw new Error("disk full");
  }
  return memoryState()(functionId, payload);
};

await test("a state worker that throws answers the call with CallFailed, not a defect", async () => {
  const exit = await Effect.runPromise(
    Effect.exit(
      call(stateGet, { key: "k", scope: "s" }).pipe(
        Effect.provide(testLayer({ state: broken }))
      )
    )
  );
  assert.ok(exit._tag === "Failure");
  const failure = Cause.findErrorOption(exit.cause);
  assert.ok(Option.isSome(failure) && failure.value instanceof CallFailed);
  assert.equal(failure.value.code, "invocation_failed");
  assert.match(failure.value.message, /disk full/u);
});
