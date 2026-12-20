// What a sign-in does to new messages, on the test clock: the bridge copies a chat's recent history
// into the homeserver as it signs in (backfill), and the look raises only messages sent from the
// time the account was kept on. While the account stays kept, a sign-in again as the same login
// keeps the line, and another login draws a new one. A record from before keep times were recorded
// gets its line at the first look that sees it, taken before that look's sync and written into the
// record. What is passed over never waits, and the sync token moves past it.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateGet } from "iii-effect/state";
import { test, vi } from "vitest";

import * as c from "../src/contracts.ts";
import { KEY, SCOPE } from "../src/raising.ts";
import { Followed } from "../src/record.ts";
import { LOGIN } from "./bridge.ts";
import { ALICE, ROOM } from "./homeserver.ts";
import { world } from "./world.ts";
import type { World } from "./world.ts";

const WHATSAPP = "messages-bridges-whatsapp";
const MINUTE = 60 * 1000;
/** When the account is signed in, in the first test. */
const KEPT = Date.parse("2026-12-10T12:00:00.000Z");

/** Runs `effect` as `caller` with the test clock at `at`, under the worker itself. */
const at = async <A, E>(
  w: World,
  time: number,
  effect: Effect.Effect<A, E, IIIWorker>,
  caller = "messages"
) =>
  await Effect.runPromise(
    Effect.result(
      Effect.gen(function* atTime() {
        yield* TestClock.setTime(time);
        return yield* effect;
      }).pipe(
        Effect.provide(Layer.provideMerge(w.layer(caller), TestClock.layer()))
      )
    )
  );

/** One look with the clock at `time`. */
const lookAt = async (w: World, time: number) => {
  const looked = await at(w, time, call(c.look, {}));
  assert.ok(looked._tag === "Success", JSON.stringify(looked));
  return looked.success;
};

const step = async (
  w: World,
  input: Parameters<typeof call<typeof c.step.input.Type, unknown, unknown>>[1]
) => {
  const answered = await w.run(call(c.step, input), "connect");
  assert.ok(answered._tag === "Success", JSON.stringify(answered));
  return answered.success;
};

/** Signs `account` in by its QR code, its done answered with the clock at `time`: when it is kept. */
const signInAt = async (
  w: World,
  account: string,
  time: number,
  scanned = LOGIN
) => {
  const first = await step(w, { account, service: WHATSAPP });
  assert.ok("sign_in_id" in first, JSON.stringify(first));
  await step(w, { account, service: WHATSAPP, sign_in_id: first.sign_in_id });
  await vi.waitFor(
    () => {
      assert.equal(w.wa.held().length, 1);
    },
    { timeout: 10_000 }
  );
  const [process] = w.wa.held();
  assert.ok(process !== undefined);
  w.wa.scan(process, scanned);
  const done = await at(
    w,
    time,
    call(c.step, { account, service: WHATSAPP, sign_in_id: first.sign_in_id }),
    "connect"
  );
  assert.ok(done._tag === "Success", JSON.stringify(done));
  assert.ok("done" in done.success, JSON.stringify(done.success));
};

const record = async (w: World) => {
  const stored = await w.run(call(stateGet, { key: KEY, scope: SCOPE }));
  assert.ok(stored._tag === "Success");
  return Schema.decodeUnknownSync(Followed)(stored.success);
};

const text = (body: string) => ({ body, msgtype: "m.text" });

const OTHER = "41790000099";

/** What the state keeps for the name main. */
const stored = async (w: World) => {
  const kept = await w.run(
    call(stateGet, {
      key: `${WHATSAPP}/main`,
      scope: "messages-bridges-accounts",
    })
  );
  assert.ok(kept._tag === "Success");
  return kept.success;
};

test("a sign-in's backfilled history is not raised: only what was sent from the sign-in on, and the sync token moves past the rest", async () => {
  const w = await world();
  const starting = await lookAt(w, KEPT - 60 * MINUTE);
  assert.equal(starting.first, true);
  await signInAt(w, "main", KEPT);
  // The bridge copies the chat's recent history in as it signs in, then a new message comes.
  w.hs.arriveAt(KEPT - 30 * MINUTE, ROOM, ALICE, text("from last week"));
  w.hs.arriveAt(KEPT - MINUTE, ROOM, ALICE, text("from a minute before"));
  const fresh = w.hs.arriveAt(KEPT + MINUTE, ROOM, ALICE, text("after"));
  const looked = await lookAt(w, KEPT + 2 * MINUTE);
  assert.deepEqual(
    [looked.new, looked.older, looked.raised, looked.codes],
    [1, 2, 1, []]
  );
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    [fresh.event_id]
  );
  // Nothing passed over waits, and the token is past all three.
  const after = await record(w);
  assert.deepEqual(after.waiting, []);
  assert.equal(after.since, fresh.event_id.slice(2));
  const again = await lookAt(w, KEPT + 3 * MINUTE);
  assert.deepEqual([again.new, again.older, again.raised], [0, 0, 0]);
});

test("a sign-in again that keeps the same login keeps the line: what was sent while it needed the person, which a failing look had not taken, is raised", async () => {
  const w = await world();
  await lookAt(w, KEPT - 60 * MINUTE);
  await signInAt(w, "main", KEPT);
  const [login] = w.wa.logins;
  assert.ok(login !== undefined);
  login.state = { state_event: "BAD_CREDENTIALS" };
  // The look fails while the login is dead and messages arrive.
  w.hs.down.now = true;
  const failing = await lookAt(w, KEPT + 5 * MINUTE);
  assert.deepEqual(failing.codes, ["homeserver_unavailable"]);
  const whileDead = w.hs.arriveAt(
    KEPT + 10 * MINUTE,
    ROOM,
    ALICE,
    text("while it was dead")
  );
  // Signed in again as the same login: the line stays where the first sign-in drew it.
  const again = KEPT + 60 * MINUTE;
  await signInAt(w, "main", again);
  assert.deepEqual(await stored(w), {
    kept_at: new Date(KEPT).toISOString(),
    login: LOGIN,
    network: "whatsapp",
  });
  w.hs.down.now = false;
  const fresh = w.hs.arriveAt(again + MINUTE, ROOM, ALICE, text("after"));
  const looked = await lookAt(w, again + 2 * MINUTE);
  assert.deepEqual([looked.new, looked.older, looked.raised], [2, 0, 2]);
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    [whileDead.event_id, fresh.event_id]
  );
});

test("a sign-in again as another login draws a new line: its backfilled history is passed over, and the chat is the new login's", async () => {
  const w = await world({ receiver: LOGIN });
  const otherRoom = "!other:example.org";
  w.hs.portal(otherRoom, OTHER, "other");
  await lookAt(w, KEPT - 60 * MINUTE);
  await signInAt(w, "main", KEPT);
  // A message while the first login is kept: the look takes the chat as that login's.
  const before = w.hs.arriveAt(
    KEPT + MINUTE,
    ROOM,
    ALICE,
    text("to the first")
  );
  const first = await lookAt(w, KEPT + 2 * MINUTE);
  assert.deepEqual([first.new, first.raised], [1, 1]);
  const [login] = w.wa.logins;
  assert.ok(login !== undefined);
  login.state = { state_event: "BAD_CREDENTIALS" };
  const again = KEPT + 60 * MINUTE;
  await signInAt(w, "main", again, OTHER);
  assert.deepEqual(await stored(w), {
    kept_at: new Date(again).toISOString(),
    login: OTHER,
    network: "whatsapp",
  });
  // The new login's bridge copies its history in: sent before the second sign-in.
  w.hs.arriveAt(KEPT + 10 * MINUTE, otherRoom, ALICE, text("its history"));
  const fresh = w.hs.arriveAt(again + MINUTE, otherRoom, ALICE, text("after"));
  const looked = await lookAt(w, again + 2 * MINUTE);
  assert.deepEqual([looked.new, looked.older, looked.raised], [1, 1, 1]);
  assert.deepEqual(
    w.handed.map((each) => [each.message_id, each.account]),
    [
      [before.event_id, `whatsapp:${LOGIN}`],
      [fresh.event_id, `whatsapp:${OTHER}`],
    ]
  );
});

/** A world whose account was kept before keep times were recorded: no kept_at. */
const keptBeforeKeepTimes = async () => {
  const w = await world();
  w.wa.logins.push({
    id: LOGIN,
    name: "+41 79 000 00 09",
    state: { state_event: "CONNECTED" },
  });
  await w.keep("main", LOGIN, "whatsapp", null);
  return w;
};

test("an account kept before keep times were recorded gets its line at the first look that sees it, taken before the sync and written into its record; a message arriving during that long-poll is raised", async () => {
  const w = await keptBeforeKeepTimes();
  await lookAt(w, KEPT - 60 * MINUTE);
  // The first look after the start waits at the homeserver, and a message arrives meanwhile.
  const looking = lookAt(w, KEPT);
  await vi.waitFor(
    () => {
      assert.equal(w.hs.held(), 1);
    },
    { timeout: 10_000 }
  );
  const live = w.hs.arriveAt(KEPT + 1000, ROOM, ALICE, text("live"));
  const looked = await looking;
  assert.deepEqual([looked.new, looked.older, looked.raised], [1, 0, 1]);
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    [live.event_id]
  );
  assert.deepEqual(await stored(w), {
    kept_at: new Date(KEPT).toISOString(),
    login: LOGIN,
    network: "whatsapp",
  });
});

test("the known cost: on the start that draws such an account's line, what was sent while the worker was down before it is passed over, once", async () => {
  const w = await keptBeforeKeepTimes();
  await lookAt(w, KEPT - 60 * MINUTE);
  // The worker stops and starts again; meanwhile two messages arrive.
  w.hs.arriveAt(KEPT - 30 * MINUTE, ROOM, ALICE, text("one"));
  w.hs.arriveAt(KEPT - 10 * MINUTE, ROOM, ALICE, text("two"));
  const looked = await lookAt(w, KEPT);
  assert.deepEqual([looked.new, looked.older, looked.raised], [0, 2, 0]);
  assert.deepEqual(w.handed, []);
});

test("once such an account has its line, a later backfill of history from before it is passed over", async () => {
  const w = await keptBeforeKeepTimes();
  await lookAt(w, KEPT - 60 * MINUTE);
  await lookAt(w, KEPT);
  // Its bridge copies older history in again (a sign-in again of the same login, say).
  w.hs.arriveAt(KEPT - 30 * MINUTE, ROOM, ALICE, text("copied in again"));
  const looked = await lookAt(w, KEPT + 10 * MINUTE);
  assert.deepEqual([looked.new, looked.older, looked.raised], [0, 1, 0]);
  assert.deepEqual(w.handed, []);
});

test("after that start, a restart loses nothing: what was sent while the worker was down is raised, and the line never moves", async () => {
  const w = await keptBeforeKeepTimes();
  await lookAt(w, KEPT - 60 * MINUTE);
  await lookAt(w, KEPT);
  // The worker stops and starts again; meanwhile two messages arrive.
  const first = w.hs.arriveAt(KEPT + 20 * MINUTE, ROOM, ALICE, text("one"));
  const second = w.hs.arriveAt(KEPT + 30 * MINUTE, ROOM, ALICE, text("two"));
  const looked = await lookAt(w, KEPT + 40 * MINUTE);
  assert.deepEqual([looked.new, looked.older, looked.raised], [2, 0, 2]);
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    [first.event_id, second.event_id]
  );
  assert.deepEqual(await stored(w), {
    kept_at: new Date(KEPT).toISOString(),
    login: LOGIN,
    network: "whatsapp",
  });
});

test("a line whose write fails holds for that pass, and the next look writes the same time", async () => {
  const w = await keptBeforeKeepTimes();
  await lookAt(w, KEPT - 60 * MINUTE);
  w.hs.arriveAt(KEPT - 30 * MINUTE, ROOM, ALICE, text("from before"));
  w.stateDown.add("state::compare-and-set");
  const first = await lookAt(w, KEPT);
  assert.deepEqual([first.new, first.older], [0, 1]);
  assert.deepEqual(await stored(w), { login: LOGIN, network: "whatsapp" });
  w.stateDown.delete("state::compare-and-set");
  await lookAt(w, KEPT + 10 * MINUTE);
  assert.deepEqual(await stored(w), {
    kept_at: new Date(KEPT).toISOString(),
    login: LOGIN,
    network: "whatsapp",
  });
});

test("the keep records when the account was kept, beside which login it is", async () => {
  const w = await world();
  await signInAt(w, "main", KEPT);
  assert.deepEqual(await stored(w), {
    kept_at: new Date(KEPT).toISOString(),
    login: LOGIN,
    network: "whatsapp",
  });
});
