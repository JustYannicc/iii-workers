import assert from "node:assert/strict";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { list } from "../src/contracts.ts";
import type { NeedYouItem } from "../src/stock-contracts.ts";
import { scan } from "../src/store.ts";
import { barrier, browser, reconcile, world } from "./world.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const TOLD = "Your Inbox needs you";

/**
 * What an agent says only the person can do: one card per session. New words are a new `since`, and the
 * next thing to do hangs on something else.
 */
const action = (
  since: number,
  {
    on = ["mac-is-awake"],
    root = "chat",
    session = root,
  }: { on?: readonly string[]; root?: string; session?: string } = {}
): NeedYouItem => ({
  harness: "iii",
  id: `ny_w_${session.length}_${session}.waits`,
  kind: "action",
  ref: { entry_ids: on },
  root_session_id: root,
  session_id: session,
  since_ms: since,
  summary: `Wake the Mac (${since})`,
});

/** A world whose waiting items change, and its sweeps at chosen times. */
const chats = () => {
  const items: unknown[] = [];
  const made = world(items);
  const at = (time: number, ...waiting: readonly unknown[]) =>
    Effect.gen(function* sweepAt() {
      yield* TestClock.setTime(time);
      items.splice(0, items.length, ...waiting);
      yield* reconcile;
    });
  const run = async <A>(program: Effect.Effect<A, unknown, IIIWorker>) =>
    await made.run(browser, program);
  /** How many different messages notify was asked for. */
  const messages = () =>
    new Set(made.deliveries.map((each) => each.deliveryId)).size;
  return { ...made, at, messages, run };
};

test("ten wordings of what only the person can do are one message", async () => {
  const { at, notices, run } = chats();
  await run(
    Effect.gen(function* reword() {
      for (let wording = 0; wording < 10; wording += 1) {
        const now = HOUR + wording * 5 * MINUTE;
        yield* at(now, action(now));
      }
      // Hours later it still stands in the Inbox, in other words again, and hangs on a timer as well.
      for (let wording = 0; wording < 10; wording += 1) {
        const now = (3 + wording) * HOUR;
        yield* at(now, action(now, { on: ["timer", "mac-is-awake"] }));
      }
      yield* at(12 * HOUR + MINUTE, action(12 * HOUR + MINUTE));
      const { items } = yield* call(list, { scope: "all" });
      assert.deepEqual(
        items.map(({ body }) => body),
        [`Wake the Mac (${12 * HOUR + MINUTE})`]
      );
    })
  );
  assert.deepEqual(notices, [TOLD]);
});

test("the next thing to do is told of, though the card never went away", async () => {
  const { at, messages, notices, run } = chats();
  await run(
    Effect.gen(function* next() {
      yield* at(HOUR, action(HOUR, { on: ["mac-is-awake", "builds"] }));
      // The computer is awake, and the agent goes on to this in the same turn.
      const phone = action(5 * HOUR, { on: ["phone-is-there", "builds"] });
      yield* at(5 * HOUR, phone);
      yield* at(5 * HOUR + MINUTE, phone);
    })
  );
  assert.deepEqual(notices, [TOLD, TOLD]);
  assert.equal(messages(), 2);
});

test("the next thing is told of too when the last one already hung on what it waits for", async () => {
  const { at, notices, run } = chats();
  await run(
    Effect.gen(function* prepared() {
      // Both observers are set before the first thing is said, or the second one joins it later.
      yield* at(HOUR, action(HOUR, { on: ["mac", "phone"] }));
      yield* at(3 * HOUR, action(3 * HOUR, { on: ["phone"] }));
      assert.equal(notices.length, 2);
      yield* at(5 * HOUR, action(5 * HOUR, { on: ["phone", "key"] }));
      assert.equal(notices.length, 2);
      yield* at(7 * HOUR, action(7 * HOUR, { on: ["key"] }));
    })
  );
  assert.equal(notices.length, 3);
});

test("ten things to do in a row are one message an hour", async () => {
  const { at, notices, run } = chats();
  await run(
    Effect.gen(function* busy() {
      for (let step = 0; step < 10; step += 1) {
        const now = HOUR + step * 10 * MINUTE;
        yield* at(now, action(now, { on: [`step-${step}`] }));
      }
    })
  );
  assert.equal(notices.length, 2);
});

test("what comes back after it was over is told again, under an id of its own", async () => {
  const { at, messages, notices, run } = chats();
  await run(
    Effect.gen(function* again() {
      yield* at(HOUR, action(HOUR));
      yield* at(HOUR + MINUTE);
      yield* at(3 * HOUR, action(3 * HOUR));
      yield* at(3 * HOUR + MINUTE, action(3 * HOUR));
    })
  );
  assert.deepEqual(notices, [TOLD, TOLD]);
  assert.equal(messages(), 2);
});

test("what comes back within the hour waits for its end, and only if it still stands", async () => {
  const { at, notices, run } = chats();
  await run(
    Effect.gen(function* soon() {
      yield* at(HOUR, action(HOUR));
      yield* at(HOUR + MINUTE);
      const second = action(HOUR + 2 * MINUTE);
      yield* at(HOUR + 2 * MINUTE, second);
      yield* at(2 * HOUR - 1, second);
      assert.equal(notices.length, 1);
      yield* at(2 * HOUR, second);
      assert.equal(notices.length, 2);
      yield* at(2 * HOUR + MINUTE);
      yield* at(2 * HOUR + 2 * MINUTE, action(2 * HOUR + 2 * MINUTE));
      yield* at(2 * HOUR + 3 * MINUTE);
      yield* at(4 * HOUR);
    })
  );
  assert.equal(notices.length, 2);
});

test("a conversation with its sub-agents has one hour, and another has its own", async () => {
  const { at, notices, run } = chats();
  await run(
    Effect.gen(function* several() {
      const main = action(HOUR);
      const helper = action(HOUR, { on: ["key"], session: "helper" });
      yield* at(HOUR, main, helper);
      yield* at(3 * HOUR, main, helper);
      yield* at(3 * HOUR + MINUTE, helper);
      assert.equal(notices.length, 1);
      const late = action(4 * HOUR, { on: ["door"], session: "late" });
      yield* at(4 * HOUR, helper, late);
      assert.equal(notices.length, 2);
      const other = action(4 * HOUR + MINUTE, { root: "other" });
      yield* at(4 * HOUR + MINUTE, helper, late, other);
    })
  );
  assert.equal(notices.length, 3);
});

test("a list that cannot be read, or not whole, ends nothing", async () => {
  const { at, mode, notices, run } = chats();
  await run(
    Effect.gen(function* gaps() {
      yield* at(HOUR, action(HOUR));
      // One row this Inbox cannot read may be the one that is missing.
      yield* at(3 * HOUR, { id: "unreadable" });
      yield* at(3 * HOUR + MINUTE, action(3 * HOUR));
      mode.listDown = true;
      yield* at(5 * HOUR);
      mode.listDown = false;
      yield* at(5 * HOUR + MINUTE, action(5 * HOUR));
    })
  );
  assert.equal(notices.length, 1);
});

test("a harness that starts again and brings its cards back one by one rings for none", async () => {
  const { at, notices, run } = chats();
  await run(
    Effect.gen(function* restarted() {
      const helper = action(HOUR, { on: ["key"], session: "helper" });
      yield* at(HOUR, action(HOUR), helper);
      const main = action(4 * HOUR);
      yield* at(4 * HOUR, main, helper);
      yield* at(5 * HOUR);
      yield* at(5 * HOUR + MINUTE, helper);
      yield* at(5 * HOUR + 2 * MINUTE, main, helper);
      yield* at(5 * HOUR + 3 * MINUTE, action(5 * HOUR), helper);
    })
  );
  assert.equal(notices.length, 1);
});

test("two sweeps at once send one message", async () => {
  const { at, deliveries, mode, run } = chats();
  await run(
    Effect.gen(function* overlapping() {
      // Both have read the receipts before either writes one.
      mode.after = barrier(scan.id, "inbox.delivery");
      yield* Effect.all([at(HOUR, action(HOUR)), at(HOUR, action(HOUR))], {
        concurrency: 2,
      });
      mode.after = barrier(scan.id, "inbox.delivery");
      const next = action(3 * HOUR, { on: ["phone"] });
      yield* Effect.all([at(3 * HOUR, next), at(3 * HOUR, next)], {
        concurrency: 2,
      });
    })
  );
  assert.equal(deliveries.length, 2);
});

test("a refused message is tried again under the same id, whatever the words are by then", async () => {
  const { at, deliveries, messages, mode, notices, run } = chats();
  mode.outboxDown = true;
  await run(
    Effect.gen(function* refused() {
      yield* at(HOUR, action(HOUR));
      yield* at(HOUR + MINUTE, action(HOUR + MINUTE));
      mode.outboxDown = false;
      yield* at(HOUR + 2 * MINUTE, action(HOUR + 2 * MINUTE));
      yield* at(HOUR + 3 * MINUTE, action(HOUR + 3 * MINUTE));
    })
  );
  assert.equal(notices.length, 1);
  assert.equal(deliveries.length, 3);
  assert.equal(messages(), 1);
});

test("a message that surely never went out does not hold up the next one", async () => {
  const { at, messages, mode, notices, run } = chats();
  mode.nowhere = true;
  await run(
    Effect.gen(function* never() {
      yield* at(HOUR, action(HOUR));
      yield* at(HOUR + MINUTE);
      mode.nowhere = false;
      yield* at(HOUR + 2 * MINUTE, action(HOUR + 2 * MINUTE));
    })
  );
  assert.equal(notices.length, 1);
  assert.equal(messages(), 2);
});

test("one that may have gone out does, for an hour", async () => {
  const { at, messages, mode, notices, run } = chats();
  mode.outboxDown = true;
  await run(
    Effect.gen(function* perhaps() {
      yield* at(HOUR, action(HOUR));
      yield* at(HOUR + MINUTE);
      mode.outboxDown = false;
      const next = action(HOUR + 2 * MINUTE);
      yield* at(HOUR + 2 * MINUTE, next);
      assert.equal(notices.length, 0);
      yield* at(2 * HOUR, next);
    })
  );
  assert.equal(notices.length, 1);
  assert.equal(messages(), 2);
});

test("a message nobody can confirm is not repeated, and the next thing is told all the same", async () => {
  const { at, deliveries, mode, run } = chats();
  mode.lost = true;
  await run(
    Effect.gen(function* unsure() {
      yield* at(HOUR, action(HOUR));
      yield* at(HOUR + MINUTE, action(HOUR + MINUTE));
      yield* at(3 * HOUR, action(3 * HOUR));
      assert.equal(deliveries.length, 1);
      yield* at(4 * HOUR, action(4 * HOUR, { on: ["phone"] }));
    })
  );
  assert.equal(deliveries.length, 2);
});

test("while the chats tell of their own cards, Inbox says nothing, and notices what is over", async () => {
  const { at, mode, notices, run } = chats();
  await run(at(HOUR, action(HOUR)));
  mode.chatNotice = true;
  await run(
    Effect.gen(function* silent() {
      yield* at(3 * HOUR);
      yield* at(4 * HOUR, action(4 * HOUR));
    })
  );
  assert.equal(notices.length, 1);
  mode.chatNotice = false;
  await run(at(5 * HOUR, action(4 * HOUR)));
  assert.equal(notices.length, 2);
});

test("a timer that is set anew for the same thing, in new words, is told of once an hour at most", async () => {
  const { at, notices, run } = chats();
  await run(
    Effect.gen(function* rearmed() {
      for (let round = 0; round < 7; round += 1) {
        const now = HOUR + round * 10 * MINUTE;
        yield* at(now, action(now, { on: ["mac-is-awake", `timer-${round}`] }));
      }
      // In the same words it is the same thing, whatever it hangs on.
      yield* at(
        9 * HOUR,
        action(2 * HOUR, { on: ["mac-is-awake", "another"] })
      );
    })
  );
  assert.equal(notices.length, 2);
});

test("a refused message is not forgotten while the list is away or empty for a moment", async () => {
  const { at, messages, mode, notices, run } = chats();
  mode.outboxDown = true;
  await run(
    Effect.gen(function* away() {
      yield* at(HOUR, action(HOUR));
      mode.listDown = true;
      yield* at(HOUR + MINUTE);
      mode.listDown = false;
      yield* at(HOUR + 2 * MINUTE);
      mode.outboxDown = false;
      yield* at(HOUR + 3 * MINUTE, action(HOUR));
    })
  );
  assert.equal(notices.length, 1);
  assert.equal(messages(), 1);
});

test("what a sub-agent adds to a refused message has a message of its own", async () => {
  const { at, messages, mode, notices, run } = chats();
  mode.outboxDown = true;
  await run(
    Effect.gen(function* joined() {
      const main = action(HOUR);
      const helper = action(HOUR, { on: ["key"], session: "helper" });
      yield* at(HOUR, main);
      mode.outboxDown = false;
      yield* at(HOUR + MINUTE, main, helper);
      yield* at(HOUR + 2 * MINUTE, main, helper);
      assert.equal(notices.length, 1);
      yield* at(2 * HOUR + MINUTE, main, helper);
    })
  );
  assert.equal(notices.length, 2);
  assert.equal(messages(), 2);
});

test("a sweep leaves a message alone that another still has in hand", async () => {
  const { at, mode, notices, run } = chats();
  const asked = Promise.withResolvers<boolean>();
  const answered = Promise.withResolvers<boolean>();
  mode.nowhere = true;
  mode.whileNotifying = () =>
    Effect.promise(async () => {
      asked.resolve(true);
      await answered.promise;
    });
  await run(
    Effect.gen(function* inHand() {
      const other = Effect.gen(function* meanwhile() {
        yield* Effect.promise(async () => await asked.promise);
        yield* at(HOUR + 1);
        answered.resolve(true);
      });
      yield* Effect.all([at(HOUR, action(HOUR)), other], { concurrency: 2 });
      mode.nowhere = false;
      // It was refused, so nothing of the hour is used up.
      yield* at(HOUR + 3 * MINUTE, action(HOUR));
    })
  );
  assert.equal(notices.length, 1);
});
