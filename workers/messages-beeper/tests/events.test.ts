import assert from "node:assert/strict";
import { test } from "node:test";

import { eventIdOf } from "../src/followed.ts";
import { world } from "./look-world.ts";
import type { Looked, World } from "./look-world.ts";
import { ROOM } from "./stand-in.ts";

// The look against stand-ins of the workers around it (look-world.ts): what it raises, records and
// leaves for later. How it claims and settles each try is attempts.test.ts.

const defaults = { mostWaiting: 100, raiseAttempts: 3 };

/** `count` looks, one after another as the timer runs them. */
const looks = async (w: World, count: number): Promise<Looked[]> => {
  if (count === 0) {
    return [];
  }
  const result = await w.look();
  return [result, ...(await looks(w, count - 1))];
};

/** Looks one after another until `done` says so, at most `most`; what each look answered. */
const looksUntil = async (
  w: World,
  done: (last: Looked) => boolean,
  most: number
): Promise<Looked[]> => {
  const result = await w.look();
  return done(result) || most <= 1
    ? [result]
    : [result, ...(await looksUntil(w, done, most - 1))];
};

await test("the first look is the starting point; then each new message is raised once, ids only", async () => {
  const w = world(defaults);
  const first = await w.look();
  assert.equal(first.first, true);
  assert.equal(first.raised, 0);
  assert.deepEqual(w.handed, []);

  w.arrive(1);
  const second = await w.look();
  assert.deepEqual([second.new, second.raised, second.waiting], [1, 1, 0]);
  assert.deepEqual(second.codes, []);
  assert.deepEqual(w.handed, [
    {
      account: "whatsapp",
      chat: ROOM,
      event_id: eventIdOf(ROOM, "n0"),
      from_me: false,
      kind: "new",
      message_id: "n0",
      network: "WhatsApp",
      sent_at: w.inbox[1]?.timestamp,
    },
  ]);
  const payload = JSON.stringify(w.handed);
  assert.ok(!payload.includes("a private hello"));
  assert.ok(!payload.includes("Ada"));

  const third = await w.look();
  assert.deepEqual([third.new, third.raised], [0, 0]);
  assert.equal(w.handed.length, 1);
});

await test("a restart neither raises again what was recorded nor loses where it got to", async () => {
  const w = world(defaults);
  await w.look();
  w.arrive(2);
  await w.look();
  assert.equal(w.handed.length, 2);
  // Each look runs on a fresh worker over the same state: the next one is a restart.
  w.arrive(1, "later");
  const after = await w.look();
  assert.deepEqual([after.new, after.raised], [1, 1]);
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    ["n0", "n1", "later0"]
  );
});

await test("a raise the engine refuses gives its attempt back and is raised again at the next look", async () => {
  const w = world(defaults);
  await w.look();
  w.arrive(1);
  w.hub.served = false;
  // More looks than raiseAttempts: a refusal never counts, so it is never given up.
  for (const refused of await looks(w, 4)) {
    assert.deepEqual(refused.codes, ["not_raised"]);
    assert.equal(refused.waiting, 1);
  }
  w.hub.served = true;
  w.hub.answer = "refuses";
  const byHub = await w.look();
  assert.deepEqual([byHub.raised, byHub.waiting], [0, 1]);
  const stored = JSON.stringify(await w.record());
  assert.match(stored, /"attempts":0/u);

  w.hub.answer = "takes";
  const taken = await w.look();
  assert.deepEqual([taken.raised, taken.waiting, taken.given_up], [1, 0, []]);
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    ["n0"]
  );
});

await test("a raise that may have landed counts, and after raiseAttempts the event is given up", async () => {
  const w = world({ mostWaiting: 100, raiseAttempts: 2 });
  await w.look();
  w.arrive(1);
  w.hub.answer = "may_have";
  const once = await w.look();
  const twice = await w.look();
  assert.deepEqual([once.codes, twice.codes], [["not_raised"], ["not_raised"]]);
  w.hub.answer = "takes";
  const given = await w.look();
  assert.deepEqual(given.codes, ["gave_up"]);
  assert.deepEqual(given.given_up, [eventIdOf(ROOM, "n0")]);
  assert.deepEqual([given.raised, given.waiting], [0, 0]);
  assert.match(JSON.stringify(await w.record()), /"given_up":\["new\//u);
  const later = await w.look();
  assert.deepEqual([later.raised, later.given_up], [0, []]);
  assert.deepEqual(w.handed, []);
});

await test("a busy stretch over more pages than one look reads is passed on whole, oldest first", async () => {
  const w = world({ ...defaults, raisesPerLook: 100 });
  await w.look();
  // Twelve pages: more than a look reads, more than may wait at once.
  w.arrive(600);
  const answered = await looksUntil(
    w,
    (last) => last.new === 0 && last.waiting === 0 && w.handed.length === 600,
    40
  );
  assert.equal(w.handed.length, 600, `not done after ${answered.length} looks`);
  const ids = w.handed.map((each) => each.message_id);
  assert.equal(new Set(ids).size, 600);
  assert.deepEqual(
    ids,
    Array.from({ length: 600 }, (_, index) => `n${index}`)
  );
  assert.ok(!answered.some((each) => each.codes.includes("cut_short")));
});

await test("with mostWaiting events waiting, a look leaves newer messages in Beeper for later", async () => {
  const w = world({ mostWaiting: 2, raiseAttempts: 5 });
  await w.look();
  w.arrive(5);
  w.hub.served = false;
  const full = await w.look();
  assert.deepEqual([full.new, full.waiting], [2, 2]);
  assert.ok(full.codes.includes("full"));
  w.hub.served = true;
  await looksUntil(w, () => w.handed.length === 5, 10);
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    ["n0", "n1", "n2", "n3", "n4"]
  );
});
