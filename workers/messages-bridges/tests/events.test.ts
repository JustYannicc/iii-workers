// The look against a stand-in homeserver and hub: the first look is the starting point; then each
// new message is handed over once, ids only, its try claimed in the record before the raise; a
// raise the engine refused gives its try back and goes out once the hub takes it; one that keeps
// failing in a way that may have landed is given up after raiseAttempts. Each run is a fresh
// worker over the same state, so every look is also a restart.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { call } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import { test } from "vitest";

import * as c from "../src/contracts.ts";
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
