// What a sign-in does to new messages, on the test clock: the bridge copies a chat's recent history
// into the homeserver as it signs in (backfill), and the look raises only messages sent from the
// time the account was kept on. A sign-in again moves that line; a record from before keep times
// were recorded draws it where the look first saw the account. What is passed over never waits,
// and the sync token moves past it.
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
const signInAt = async (w: World, account: string, time: number) => {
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
  w.wa.scan(process);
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

test("a sign-in again of a login that needed the person moves the line", async () => {
  const w = await world();
  await lookAt(w, KEPT - 60 * MINUTE);
  await signInAt(w, "main", KEPT);
  const [login] = w.wa.logins;
  assert.ok(login !== undefined);
  login.state = { state_event: "BAD_CREDENTIALS" };
  const again = KEPT + 60 * MINUTE;
  await signInAt(w, "main", again);
  // Backfilled again at the second sign-in: what was sent before it is passed over.
  w.hs.arriveAt(KEPT + 10 * MINUTE, ROOM, ALICE, text("while it was dead"));
  const fresh = w.hs.arriveAt(again + MINUTE, ROOM, ALICE, text("after"));
  const looked = await lookAt(w, again + 2 * MINUTE);
  assert.deepEqual([looked.new, looked.older, looked.raised], [1, 1, 1]);
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    [fresh.event_id]
  );
});

test("an account kept before keep times were recorded raises nothing of the backlog already there when the look first sees it", async () => {
  const w = await world();
  w.wa.logins.push({
    id: LOGIN,
    name: "+41 79 000 00 09",
    state: { state_event: "CONNECTED" },
  });
  await w.keep("main", LOGIN, "whatsapp", null);
  await lookAt(w, KEPT - 60 * MINUTE);
  // The backlog the bridge copied in before this worker first looked at the account.
  w.hs.arriveAt(KEPT - 30 * MINUTE, ROOM, ALICE, text("an old one"));
  const first = await lookAt(w, KEPT);
  assert.deepEqual([first.new, first.older, first.raised], [0, 1, 0]);
  // From when the look first saw it on, messages are raised.
  const fresh = w.hs.arriveAt(KEPT + MINUTE, ROOM, ALICE, text("a new one"));
  const next = await lookAt(w, KEPT + 2 * MINUTE);
  assert.deepEqual([next.new, next.older, next.raised], [1, 0, 1]);
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    [fresh.event_id]
  );
});

test("the keep records when the account was kept, beside which login it is", async () => {
  const w = await world();
  await signInAt(w, "main", KEPT);
  const stored = await w.run(
    call(stateGet, {
      key: `${WHATSAPP}/main`,
      scope: "messages-bridges-accounts",
    })
  );
  assert.ok(stored._tag === "Success");
  assert.deepEqual(stored.success, {
    kept_at: new Date(KEPT).toISOString(),
    login: LOGIN,
    network: "whatsapp",
  });
});
