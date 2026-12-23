import assert from "node:assert/strict";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { answer, ask, get } from "../src/contracts.ts";
import type { NeedYouItem } from "../src/stock-contracts.ts";
import { mark } from "../src/store.ts";
import { browser, reconcile, reply, request, world } from "./world.ts";

/** As the harness lists a held call: `since_ms` is the gate's `pending_at`. */
const waiting: NeedYouItem = {
  id: "ny_a_1_s.c",
  kind: "approval",
  session_id: "s",
  root_session_id: "s",
  ref: { function_call_id: "c" },
  since_ms: 1000,
  harness: "iii",
  summary: "A call waits",
};
const minute = TestClock.adjust("1 minutes");

test("a decided call's message and its reminder are taken back, once", async () => {
  const { deliveries, mode, run, withdrawn } = world([waiting]);
  mode.unknown = true;
  await run(
    browser,
    Effect.gen(function* story() {
      yield* reconcile;
      mode.unknown = false;
      yield* TestClock.adjust("5 minutes");
      yield* reconcile;
      yield* reconcile;
      assert.equal(deliveries.length, 2);
      assert.deepEqual(withdrawn, []);
      mode.settled = true;
      yield* reconcile;
      yield* minute;
      yield* reconcile;
    })
  );
  for (const { deliveryId } of deliveries) {
    const asked = withdrawn.filter((each) => each === deliveryId);
    assert.equal(asked.length, 1);
  }
  assert.equal(new Set(withdrawn).size, withdrawn.length);
});

test("a message sent without its refused link is taken back too", async () => {
  const { deliveries, mode, run, withdrawn } = world([waiting]);
  mode.linkRefused = true;
  await run(browser, reconcile);
  mode.settled = true;
  await run(browser, reconcile);
  assert.ok(withdrawn.includes(deliveries[1]?.deliveryId ?? "none"));
});

test("a call the gate still holds keeps its message, whatever the harness lists", async () => {
  const index = [waiting];
  const { mode, run, withdrawn } = world(index);
  await run(browser, reconcile);
  index.pop();
  await run(browser, reconcile);
  mode.gateDown = true;
  mode.settled = true;
  await run(browser, reconcile);
  assert.deepEqual(withdrawn, []);
  mode.gateDown = false;
  await run(browser, reconcile);
  assert.ok(withdrawn.length > 0);
});

test("a new request under the same call keeps its own message and loses only the old one", async () => {
  const index = [waiting];
  const { deliveries, mode, run, withdrawn } = world(index);
  await run(browser, reconcile);
  index.splice(0, 1, { ...waiting, since_ms: 2000 });
  mode.askedAt = 2000;
  await run(browser, reconcile);
  await run(browser, reconcile);
  assert.equal(deliveries.length, 2);
  assert.ok(withdrawn.includes(deliveries[0]?.deliveryId ?? "none"));
  assert.ok(!withdrawn.includes(deliveries[1]?.deliveryId ?? "none"));
});

test("a message that may still be on its way is taken back only later", async () => {
  const { deliveries, mode, run, withdrawn } = world([waiting]);
  mode.unknown = true;
  await run(
    browser,
    Effect.gen(function* story() {
      yield* reconcile;
      mode.settled = true;
      yield* minute;
      yield* reconcile;
      assert.deepEqual(withdrawn, []);
      yield* minute;
      yield* reconcile;
    })
  );
  assert.equal(withdrawn[0], deliveries[0]?.deliveryId);
});

test("an answered or expired question's message is taken back, an open one's stays", async () => {
  const { deliveries, run, withdrawn } = world();
  await run(
    browser,
    Effect.gen(function* story() {
      const { id } = yield* call(ask, request);
      yield* call(ask, { ...request, expiresAt: 60_000, requestId: "second" });
      yield* call(ask, { ...request, requestId: "third" });
      yield* reconcile;
      assert.deepEqual(withdrawn, []);
      yield* call(answer, reply(id));
      yield* minute;
      yield* reconcile;
      yield* reconcile;
    })
  );
  const [first, second, third] = deliveries.map((each) => each.deliveryId);
  assert.ok(withdrawn.includes(first ?? "none"));
  assert.ok(withdrawn.includes(second ?? "none"));
  assert.ok(!withdrawn.includes(third ?? "none"));
  assert.equal(new Set(withdrawn).size, withdrawn.length);
});

test("a withdrawal that fails stops nothing and is not repeated", async () => {
  const { mode, notices, run, withdrawn } = world([waiting]);
  await run(browser, reconcile);
  const { id } = await run("drafts", call(ask, request));
  mode.settled = true;
  mode.outboxDown = true;
  await run(browser, call(answer, reply(id)));
  await run(browser, reconcile);
  const kept = await run("drafts", call(get, { id }));
  assert.equal(kept.status, "answered");
  const asked = withdrawn.length;
  await run(browser, reconcile);
  assert.equal(withdrawn.length, asked);
  assert.equal(notices.length, 2);
});

test("a call marked as allowed keeps its message until the gate lets go of it", async () => {
  const { mode, run, withdrawn } = world([waiting]);
  await run(browser, reconcile);
  // The gate marks a call before it releases it, and takes the mark back when that fails.
  mode.held = { approved: true };
  await run(browser, reconcile);
  assert.deepEqual(withdrawn, []);
  mode.held = {};
  await run(browser, reconcile);
  assert.deepEqual(withdrawn, []);
  mode.settled = true;
  await run(browser, reconcile);
  assert.ok(withdrawn.length > 0);
});

test("a slow notify holds a sweep up for half a minute at most, and the rest go next time", async () => {
  const calls = ["a", "b", "c", "d"].map((name) => ({
    ...waiting,
    id: `ny_a_1_s.${name}`,
    ref: { function_call_id: name },
  }));
  const { deliveries, mode, run, withdrawn } = world(calls);
  await run(
    browser,
    Effect.gen(function* story() {
      yield* reconcile;
      assert.equal(deliveries.length, 4);
      mode.settled = true;
      mode.whileWithdrawing = () => TestClock.adjust("9 seconds");
      yield* reconcile;
      // Two ids each: the third call's begin after 36 seconds, too late.
      assert.equal(withdrawn.length, 4);
      yield* reconcile;
    })
  );
  assert.equal(withdrawn.length, 8);
  assert.equal(new Set(withdrawn).size, 8);
});

test("behind a slow gate every message still gets its turn", async () => {
  const names = ["a", "b", "c", "d", "e", "f", "g", "h"];
  const { mode, run, withdrawn } = world(
    names.map((name) => ({
      ...waiting,
      id: `ny_a_1_s.${name}`,
      ref: { function_call_id: name },
    }))
  );
  await run(
    browser,
    Effect.gen(function* story() {
      // Messages about agents' own questions, which are never taken back.
      yield* Effect.forEach(Array.from({ length: 40 }).keys(), (index) =>
        mark({ at: 0, key: `notify/${index}`, status: "sent" })
      );
      yield* reconcile;
      // Half a minute is over after five of the eight.
      mode.afterHeld = () => TestClock.adjust("6 seconds");
      mode.over.add("h");
      for (const _ of names) {
        yield* reconcile;
      }
    })
  );
  // Both ids of the one message, once.
  assert.equal(withdrawn.length, 2);
});
