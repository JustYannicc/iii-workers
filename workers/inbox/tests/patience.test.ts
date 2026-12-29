import assert from "node:assert/strict";

import { Deferred, Effect } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { ask } from "../src/contracts.ts";
import type { AskEntry, NeedYouItem } from "../src/stock-contracts.ts";
import { browser, reconcile, request, world } from "./world.ts";

const HOUR = 3_600_000;
const row = (
  id: string,
  kind: string,
  ref: NeedYouItem["ref"],
  since: number
): NeedYouItem => ({
  harness: "iii",
  id,
  kind,
  ref,
  root_session_id: "s",
  session_id: "s",
  since_ms: since,
  summary: "Something waits",
});
const held = (since: number) =>
  row("ny_a_1_s.c", "approval", { function_call_id: "c" }, since);
const action = (since: number, on = "mac") =>
  row("ny_w_1_s.waits", "action", { entry_ids: [on] }, since);
const question = (since: number) =>
  row("ny_q_1_s.q", "question", { question_id: "q" }, since);
const asked = (since: number, lasts?: number): AskEntry => ({
  about: { class: "choice" },
  asked_at: since,
  question_id: "q",
  questions: [
    {
      header: "Draft",
      multi_select: false,
      options: [],
      question: "Which draft?",
    },
  ],
  session_id: "s",
  state: "open",
  ...(lasts !== undefined && { expires_at: since + lasts }),
});

/** A world that waits 30 seconds, at a time long after the start, with what waits there. */
const patient = (...waiting: readonly NeedYouItem[]) => {
  const items: unknown[] = [...waiting];
  const made = world(items);
  made.mode.waitSeconds = 30;
  made.mode.askedAt = HOUR;
  return {
    ...made,
    items,
    /** `story` gets what is done once notify was handed a message. */
    tell: async (
      story: (
        rung: Effect.Effect<boolean>
      ) => Effect.Effect<void, unknown, IIIWorker>
    ) => {
      await made.run(
        browser,
        Effect.gen(function* tell() {
          const handed = yield* Deferred.make<boolean>();
          made.mode.whileNotifying = () =>
            Deferred.succeed(handed, true).pipe(Effect.asVoid);
          yield* story(Deferred.await(handed));
        })
      );
    },
  };
};
const sweepAt = (time: number) =>
  Effect.gen(function* sweep() {
    yield* TestClock.setTime(time);
    yield* reconcile;
  });

const KINDS = [held(HOUR), action(HOUR), question(HOUR)];

test.each(KINDS)(
  "a message goes out once its item has waited, without another sweep: $kind",
  async (each) => {
    const { asks, deliveries, tell } = patient(each);
    asks.push(asked(HOUR));
    await tell((rung) =>
      Effect.gen(function* story() {
        yield* sweepAt(HOUR + 400);
        yield* sweepAt(HOUR + 29_000);
        assert.equal(deliveries.length, 0);
        yield* TestClock.setTime(HOUR + 30_000);
        yield* rung;
        // The minute's sweep finds it told.
        yield* sweepAt(HOUR + 60_000);
      })
    );
    assert.equal(deliveries.length, 1);
  }
);

test.each(KINDS)(
  "what is dealt with in the meantime rings no phone: $kind",
  async (each) => {
    const { asks, deliveries, items, mode, tell } = patient(each);
    asks.push(asked(HOUR));
    await tell(() =>
      Effect.gen(function* story() {
        yield* sweepAt(HOUR + 400);
        items.length = 0;
        asks.length = 0;
        mode.settled = true;
        yield* sweepAt(HOUR + 31_000);
        yield* sweepAt(HOUR + 90_000);
      })
    );
    assert.equal(deliveries.length, 0);
  }
);

test("after a restart the minute's sweep tells of what waits", async () => {
  const { deliveries, tell } = patient(held(HOUR));
  await tell(() => sweepAt(HOUR + 400));
  assert.equal(deliveries.length, 0);
  // Another run is another worker on the same state.
  await tell(() => sweepAt(HOUR + 60_000));
  assert.equal(deliveries.length, 1);
});

test("a question of an automation is told of once it has waited, without a sweep", async () => {
  const { deliveries, tell } = patient();
  await tell((rung) =>
    Effect.gen(function* story() {
      yield* TestClock.setTime(HOUR);
      yield* call(ask, request);
      assert.equal(deliveries.length, 0);
      yield* TestClock.setTime(HOUR + 30_000);
      yield* rung;
    })
  );
  assert.equal(deliveries.length, 1);
});

test("a stop in the middle of a look leaves nothing unheard", async () => {
  const { asks, deliveries, mode, tell } = patient(question(HOUR));
  asks.push(asked(HOUR));
  await tell(() =>
    Effect.gen(function* story() {
      yield* sweepAt(HOUR + 400);
      const noted = yield* Deferred.make<boolean>();
      // The message is noted and not sent yet when the worker begins to stop.
      mode.after = (id, scope) =>
        id === "inbox::state::compare-and-set" && scope === "inbox.delivery"
          ? Deferred.succeed(noted, true).pipe(
              Effect.andThen(Effect.yieldNow.pipe(Effect.repeat({ times: 50 })))
            )
          : Effect.void;
      yield* TestClock.setTime(HOUR + 30_000);
      yield* Deferred.await(noted);
    })
  );
  mode.after = () => Effect.void;
  await tell(() => sweepAt(HOUR + 60_000));
  assert.equal(deliveries.length, 1);
});

test("a question that runs out soon is told of at once, and one with time waits", async () => {
  const soon = patient(question(HOUR));
  soon.asks.push(asked(HOUR, 5 * 60_000));
  await soon.tell(() => sweepAt(HOUR + 400));
  assert.equal(soon.deliveries.length, 1);

  const later = patient(question(HOUR));
  later.asks.push(asked(HOUR, 10 * 60_000));
  await later.tell(() => sweepAt(HOUR + 400));
  assert.equal(later.deliveries.length, 0);
});

test("nothing waits when the wait is 0, or when an item's time has yet to come", async () => {
  const atOnce = patient(held(HOUR));
  atOnce.mode.waitSeconds = 0;
  await atOnce.tell(() => sweepAt(HOUR));
  assert.equal(atOnce.deliveries.length, 1);

  const ahead = patient(held(HOUR));
  await ahead.tell(() => sweepAt(HOUR - 5000));
  assert.equal(ahead.deliveries.length, 1);
});

test("an agent that words its card anew every 20 seconds is heard 30 seconds after the first", async () => {
  const { deliveries, items, tell } = patient(action(HOUR));
  await tell((rung) =>
    Effect.gen(function* story() {
      yield* sweepAt(HOUR + 400);
      items.splice(0, 1, action(HOUR + 20_000, "another timer"));
      yield* sweepAt(HOUR + 20_400);
      yield* TestClock.setTime(HOUR + 29_000);
      assert.equal(deliveries.length, 0);
      yield* TestClock.setTime(HOUR + 30_000);
      yield* rung;
      for (let at = HOUR + 40_000; at < HOUR + 300_000; at += 20_000) {
        items.splice(0, 1, action(at, "another timer"));
        yield* sweepAt(at + 400);
      }
    })
  );
  assert.equal(deliveries.length, 1);
});

test("a list that can't be read starts no wait again", async () => {
  const { deliveries, items, mode, tell } = patient(action(HOUR, "door"));
  await tell(() =>
    Effect.gen(function* story() {
      yield* sweepAt(HOUR + 30_000);
      assert.equal(deliveries.length, 1);
      const next = 3 * HOUR;
      items.splice(0, 1, action(next, "mac"));
      yield* sweepAt(next + 400);
      mode.listDown = true;
      yield* sweepAt(next + 10_000);
      mode.listDown = false;
      items.splice(0, 1, action(next + 20_000, "timer"));
      yield* sweepAt(next + 30_000);
    })
  );
  assert.equal(deliveries.length, 2);
});

test("what came up after a chat had nothing to do has a wait of its own", async () => {
  const { deliveries, items, tell } = patient(action(HOUR));
  await tell(() =>
    Effect.gen(function* story() {
      yield* sweepAt(HOUR + 400);
      items.length = 0;
      yield* sweepAt(HOUR + 10_000);
      items.push(action(HOUR + 20_000));
      yield* sweepAt(HOUR + 31_000);
      assert.equal(deliveries.length, 0);
      yield* sweepAt(HOUR + 50_000);
    })
  );
  assert.equal(deliveries.length, 1);
});

test("the next thing to do in a chat waits as well, once the hour allows a message", async () => {
  const { deliveries, items, tell } = patient(action(HOUR));
  await tell(() =>
    Effect.gen(function* story() {
      yield* sweepAt(HOUR + 30_000);
      assert.equal(deliveries.length, 1);
      const next = 3 * HOUR;
      items.splice(0, 1, action(next, "door"));
      yield* sweepAt(next + 400);
      assert.equal(deliveries.length, 1);
      yield* sweepAt(next + 30_000);
    })
  );
  assert.equal(deliveries.length, 2);
});
