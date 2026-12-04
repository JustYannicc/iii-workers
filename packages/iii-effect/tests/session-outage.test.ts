// Nothing stays stored for ever and nothing is lost when the store goes away: touches return at
// once and land later, ends that fall in an outage happen once it is back, and a new process
// finishes what its predecessor left.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Fiber, Layer, PubSub, Stream } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";

import { defineSession, memoryState } from "../src/index.ts";
import type { MemoryState } from "../src/index.ts";
import {
  SCOPE,
  advance,
  at,
  say,
  sessionWorker,
  sessionsIn,
  settle,
  storedKeys,
  switchboard,
  turnsIn,
} from "./sessions.ts";

const chat = defineSession({ idle: "1 minute", name: "chat" });
const slow = defineSession({ idle: "30 minutes", name: "chat" });

const count = (calls: readonly string[], id: string) =>
  calls.filter((made) => made === id).length;

await test("a touch returns at once while the store is away; its writes land once it is back", async () => {
  const state = memoryState();
  const events: WideEvent[] = [];
  const board = switchboard();
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* outage() {
        const worker = yield* Layer.build(
          sessionWorker({ board, events, session: slow, state })
        );
        yield* say(worker, "c1", "hi", { tokens: 10 });
        board.away = true;
        // Ten minutes of touches with the store away: none of them waits for it.
        for (let minute = 0; minute < 10; minute += 1) {
          yield* advance(60, 30);
          const touch = yield* Effect.forkChild(
            say(worker, "c1", `m${minute}`, { tokens: 10 })
          );
          yield* settle;
          assert.ok(
            touch.pollUnsafe() !== undefined,
            "the touch waited for the store"
          );
          yield* Fiber.join(touch);
        }
        // Each touch after the first failure carries it.
        const last = turnsIn(events).at(-1);
        assert.match(String(at(last, "session.chat.error")), /away/u);
        assert.equal(sessionsIn(events).length, 0);
        board.away = false;
        yield* advance(40, 5);
        yield* say(worker, "c1", "bye", { end: true });
        yield* settle;
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  const sessions = sessionsIn(events);
  assert.equal(sessions.length, 1);
  assert.equal(at(sessions[0], "session.end"), "closed");
  assert.deepEqual(at(sessions[0], "usage"), { tokens: 110, turns: 11 });
  assert.equal(at(sessions[0], "session.touches"), 23);
  assert.deepEqual(storedKeys(state), []);
});

await test("an idle end that falls while the store is away happens once it is back", async () => {
  const state = memoryState();
  const events: WideEvent[] = [];
  const board = switchboard();
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* outage() {
        const worker = yield* Layer.build(
          sessionWorker({ board, events, session: slow, state })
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

/** Store `value` under `key` as an earlier process would have left it. */
const leave = (state: MemoryState, key: string, value: unknown) => {
  state("state::compare-and-set", { key, scope: SCOPE, value });
};

const record = (key: string, extra: Record<string, unknown>) => ({
  dropped: 0,
  fields: { chat: { last: key } },
  id: `id-${key}`,
  invocations: [],
  key,
  last: 0,
  links: [],
  opened: 0,
  span: "0000000000000001",
  touches: 1,
  trace: "00000000000000000000000000000001",
  ...extra,
});

await test("a new process finishes what its predecessor left: closes once, open sessions resumed", async () => {
  const state = memoryState();
  leave(state, "open", record("open", { phase: "open" }));
  // Older versions: no phase at all, a claim, a gone marker.
  leave(state, "legacy", record("legacy", {}));
  leave(
    state,
    "closing",
    record("closing", { end: "closed", phase: "closing" })
  );
  leave(
    state,
    "claimed",
    record("claimed", {
      claim: { at: 0, by: "x", end: "idle" },
      phase: "closing",
    })
  );
  leave(state, "gone", {
    at: 0,
    by: "x",
    id: "id-gone",
    key: "gone",
    phase: "gone",
  });
  leave(state, "junk", { not: "a session" });
  const events: WideEvent[] = [];
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* successor() {
        yield* Layer.build(sessionWorker({ events, session: chat, state }));
        yield* settle;
        assert.deepEqual(
          sessionsIn(events).map((event) => [
            at(event, "session.key"),
            at(event, "session.end"),
          ]),
          [
            ["closing", "closed"],
            ["claimed", "idle"],
          ]
        );
        yield* advance(65, 5);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  const ended = sessionsIn(events).map((event) => at(event, "session.key"));
  assert.deepEqual(
    ended.toSorted((a, b) => String(a).localeCompare(String(b))),
    ["claimed", "closing", "legacy", "open"]
  );
  assert.deepEqual(storedKeys(state), ["junk"]);
});

await test("a process that starts while the store is away loads it once it is back", async () => {
  const state = memoryState();
  leave(state, "c1", record("c1", { phase: "open" }));
  const events: WideEvent[] = [];
  const board = switchboard();
  board.away = true;
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* restartInOutage() {
        yield* Layer.build(
          sessionWorker({ board, events, session: chat, state })
        );
        yield* advance(30);
        board.away = false;
        yield* advance(120, 5);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  assert.equal(sessionsIn(events).length, 1);
  assert.deepEqual(storedKeys(state), []);
});

await test("a reconnect lists the store again and reads only records it does not know", async () => {
  const state = memoryState();
  const events: WideEvent[] = [];
  const board = switchboard();
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* reconnect() {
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
        yield* say(worker, "c1", "hi");
        yield* say(worker, "c2", "hi");
        yield* settle;
        leave(state, "c3", record("c3", { phase: "open" }));
        const before = {
          gets: count(board.calls, "state::get"),
          lists: count(board.calls, "state::list_keys"),
        };
        for (let sweep = 0; sweep < 3; sweep += 1) {
          yield* PubSub.publish(reconnected, undefined);
          yield* settle;
        }
        assert.equal(count(board.calls, "state::list_keys"), before.lists + 3);
        // c3 once, then never again; c1 and c2 never.
        assert.equal(count(board.calls, "state::get"), before.gets + 1);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  assert.equal(count(board.calls, "state::list"), 0);
});
