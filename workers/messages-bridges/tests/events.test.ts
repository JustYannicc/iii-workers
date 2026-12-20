// The look against a stand-in homeserver and hub: the first look is the starting point; then each
// new message is handed over once, ids only, its try claimed in the record before the raise; a
// raise the engine refused gives its try back and goes out once the hub takes it; one that keeps
// failing in a way that may have landed is given up after raiseAttempts. Each run is a fresh
// worker over the same state, so every look is also a restart.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import { onTestFinished, test, vi } from "vitest";

import * as c from "../src/contracts.ts";
import { events } from "../src/events.ts";
import { KEY, SCOPE } from "../src/raising.ts";
import { eventIdOf, Followed } from "../src/record.ts";
import { LOGIN, PHONE } from "./bridge.ts";
import { ALICE, MANAGEMENT, OWN_GHOST, ROOM, USER } from "./homeserver.ts";
import { MATRIX_TOKEN, world } from "./world.ts";
import type { World } from "./world.ts";

const look = async (w: World) => {
  const result = await w.run(call(c.look, {}));
  assert.ok(
    result._tag === "Success",
    `the look failed: ${JSON.stringify(result)}`
  );
  return result.success;
};

const record = async (w: World) => {
  const result = await w.run(call(stateGet, { key: KEY, scope: SCOPE }));
  assert.ok(result._tag === "Success");
  return Schema.decodeUnknownSync(Followed)(result.success);
};

const signedIn = async (given: Parameters<typeof world>[0] = {}) => {
  const w = await world(given);
  w.wa.logins.push({
    id: LOGIN,
    name: PHONE,
    state: { state_event: "CONNECTED" },
  });
  // Signed in through connect: an account here keeps the login.
  await w.keep("personal");
  return w;
};

test("the first look is the starting point; then each new message is handed over once, ids only", async () => {
  const w = await signedIn();
  w.hs.arrive(ROOM, ALICE, { body: "from before", msgtype: "m.text" });
  const first = await look(w);
  assert.deepEqual([first.first, first.raised], [true, 0]);
  assert.deepEqual(w.handed, []);

  const hello = w.hs.arrive(ROOM, ALICE, {
    body: "a private hello",
    msgtype: "m.text",
  });
  const mine = w.hs.arrive(ROOM, OWN_GHOST, {
    body: "from my phone",
    msgtype: "m.text",
  });
  w.hs.arrive(MANAGEMENT, USER, { body: "not a chat", msgtype: "m.text" });
  w.hs.arrive(ROOM, ALICE, {
    body: "* edited",
    "m.new_content": { body: "edited", msgtype: "m.text" },
    "m.relates_to": { event_id: hello.event_id, rel_type: "m.replace" },
    msgtype: "m.text",
  });
  const second = await look(w);
  assert.deepEqual(
    [second.new, second.raised, second.waiting, second.codes],
    [2, 2, 0, []]
  );
  assert.deepEqual(w.handed, [
    {
      account: `whatsapp:${LOGIN}`,
      chat: ROOM,
      event_id: eventIdOf(ROOM, hello.event_id),
      from_me: false,
      kind: "new",
      message_id: hello.event_id,
      network: "WhatsApp",
      sent_at: new Date(hello.origin_server_ts).toISOString(),
    },
    {
      account: `whatsapp:${LOGIN}`,
      chat: ROOM,
      event_id: eventIdOf(ROOM, mine.event_id),
      from_me: true,
      kind: "new",
      message_id: mine.event_id,
      network: "WhatsApp",
      sent_at: new Date(mine.origin_server_ts).toISOString(),
    },
  ]);
  const payload = JSON.stringify([w.handed, w.events]);
  for (const private_ of [
    "a private hello",
    "from my phone",
    "Alice Example",
    MATRIX_TOKEN,
  ]) {
    assert.ok(!payload.includes(private_), `${private_} left the worker`);
  }

  const third = await look(w);
  assert.deepEqual([third.new, third.raised], [0, 0]);
  assert.equal(w.handed.length, 2);
});

test("a raise the engine refused gives its try back, and goes out once the hub takes it", async () => {
  const w = await signedIn({ hub: "refuses", raiseAttempts: 2 });
  await look(w);
  const hello = w.hs.arrive(ROOM, ALICE, { body: "hello", msgtype: "m.text" });
  // Looks one after another, as the timer runs them.
  const first = await look(w);
  const second = await look(w);
  const third = await look(w);
  for (const refused of [first, second, third]) {
    assert.ok(refused.codes.includes("not_raised"));
    assert.equal(refused.waiting, 1);
  }
  // Refused three times with raiseAttempts 2: never counted, so never given up.
  const kept = await record(w);
  assert.deepEqual(
    kept.waiting.map((each) => each.attempts),
    [0]
  );
  w.hub.answer = "takes";
  const taken = await look(w);
  assert.deepEqual([taken.raised, taken.waiting], [1, 0]);
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    [hello.event_id]
  );
  const after = await record(w);
  assert.deepEqual(after.seen, [eventIdOf(ROOM, hello.event_id)]);
});

test("each try is claimed in the record before its raise, one claim per raise", async () => {
  const w = await signedIn({ hub: "refuses" });
  await look(w);
  const hello = w.hs.arrive(ROOM, ALICE, { body: "hello", msgtype: "m.text" });
  await look(w);
  w.hub.answer = "takes";
  await look(w);
  // As the hub was asked each time, the record already held that raise's one try; the refused
  // one was given back before the next.
  assert.deepEqual(w.claimed, [1, 1]);
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    [hello.event_id]
  );
});

test("an unreadable record starts again from now, and says so", async () => {
  const w = await signedIn();
  await look(w);
  await w.run(
    call(stateSet, { key: KEY, scope: SCOPE, value: "not a record" })
  );
  w.hs.arrive(ROOM, ALICE, { body: "lost to the reset", msgtype: "m.text" });
  const restarted = await look(w);
  assert.ok(restarted.codes.includes("record_unreadable"));
  assert.equal(restarted.first, true);
  assert.deepEqual(w.handed, []);
});

test("the look never spins: a homeserver that answers at once is asked once per lookGapSeconds, and a failed look waits retrySeconds", async () => {
  const w = await signedIn({
    settings: {
      events: true,
      lookGapSeconds: 2,
      retrySeconds: 15,
      syncSeconds: 1,
    },
  });
  // A homeserver that answers every sync at once, as one that does not hold its long-poll.
  w.hs.longPoll.on = false;
  const syncs = () =>
    w.hs.recorded.filter((each) => each.path === "/_matrix/client/v3/sync");
  const followed = await w.run(
    Effect.scoped(
      Effect.gen(function* following() {
        const clock = yield* TestClock.testClockWith(Effect.succeed);
        /** Waits until `count` syncs were asked and the loop sleeps until `at`, on the test clock. */
        const parked = (count: number, at: number) =>
          Effect.promise(async () => {
            await vi.waitFor(
              () => {
                assert.equal(syncs().length, count);
                assert.ok(
                  clock.stateUnsafe().sleeps.some(([until]) => until === at),
                  `no sleep until ${at}: ${JSON.stringify(clock.stateUnsafe().sleeps.map(([until]) => until))}`
                );
              },
              { timeout: 10_000 }
            );
          });
        yield* Layer.build(events);
        // The first look is the starting point, answered at once; the next waits out the gap.
        yield* parked(1, 2000);
        for (const count of [2, 3, 4, 5]) {
          yield* TestClock.adjust("2 seconds");
          yield* parked(count, count * 2000);
        }
        // Each look after the first asks the homeserver to hold its poll for syncSeconds.
        assert.deepEqual(
          syncs()
            .slice(1)
            .map((each) => each.query.timeout),
          ["1000", "1000", "1000", "1000"]
        );

        // A look the homeserver fails waits retrySeconds, not the gap.
        w.hs.down.now = true;
        yield* TestClock.adjust("2 seconds");
        yield* parked(6, 10_000 + 15_000);
        w.hs.down.now = false;
        yield* TestClock.adjust("2 seconds");
        yield* parked(6, 25_000);
        yield* TestClock.adjust("13 seconds");
        yield* parked(7, 27_000);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(
    followed._tag === "Success",
    `the loop failed: ${JSON.stringify(followed)}`
  );
});

test("the stand-in homeserver holds a sync since a token until something arrives, or until its timeout runs out", async () => {
  const timers: { ms: number; fire: () => void; live: boolean }[] = [];
  const w = await signedIn({
    timer: (ms, fire) => {
      const held = { fire, live: true, ms };
      timers.push(held);
      return () => {
        held.live = false;
      };
    },
  });
  // The first look asks where the homeserver is now, which is answered at once.
  const starting = await look(w);
  assert.equal(starting.first, true);

  const waiting = look(w);
  await vi.waitFor(
    () => {
      assert.equal(w.hs.held(), 1);
    },
    { timeout: 10_000 }
  );
  // Held for the look's syncSeconds, until a message arrives.
  assert.deepEqual(
    timers.map((each) => each.ms),
    [1000]
  );
  w.hs.arrive(ROOM, ALICE, { body: "a private hello", msgtype: "m.text" });
  const arrived = await waiting;
  assert.deepEqual([arrived.new, arrived.codes], [1, []]);
  assert.deepEqual(
    timers.map((each) => each.live),
    [false]
  );

  const empty = look(w);
  await vi.waitFor(
    () => {
      assert.equal(w.hs.held(), 1);
    },
    { timeout: 10_000 }
  );
  const timeout = timers.at(-1);
  assert.ok(timeout?.live === true);
  timeout.fire();
  const nothing = await empty;
  assert.deepEqual([nothing.new, nothing.raised, nothing.codes], [0, 0, []]);
  assert.equal(w.hs.held(), 0);
});

test("a kept login's new message in a room naming it as receiver is raised while its bridge's provisioning API is down: the look asks no bridge", async () => {
  const w = await signedIn({ receiver: LOGIN });
  const first = await look(w);
  assert.equal(first.first, true);
  w.wa.whoamiFails.now = true;
  const asked = w.wa.recorded.length;
  const hello = w.hs.arrive(ROOM, ALICE, {
    body: "a private hello",
    msgtype: "m.text",
  });
  const looked = await look(w);
  assert.deepEqual([looked.new, looked.raised, looked.codes], [1, 1, []]);
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    [hello.event_id]
  );
  assert.deepEqual(w.wa.recorded.slice(asked), []);
});

test("a room naming no receiver while its bridge does not answer: nothing is taken and the token stays, then it is raised once the bridge answers", async () => {
  const w = await signedIn();
  await look(w);
  w.wa.whoamiFails.now = true;
  const hello = w.hs.arrive(ROOM, ALICE, {
    body: "a private hello",
    msgtype: "m.text",
  });
  const held = await look(w);
  assert.deepEqual(
    [held.new, held.raised, held.codes],
    [0, 0, ["logins_unread"]]
  );
  assert.equal(w.handed.length, 0);
  w.wa.whoamiFails.now = false;
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(Date.now() + 15_000);
  const looked = await look(w);
  assert.deepEqual([looked.new, looked.raised, looked.codes], [1, 1, []]);
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    [hello.event_id]
  );
});
