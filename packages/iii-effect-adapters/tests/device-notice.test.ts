import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { testLayer } from "iii-effect";
import { test } from "vitest";

import {
  deviceTakesNotices,
  noticeToDevice,
  takingBack,
} from "../src/device-notice.ts";
import { deviceQueue } from "./support/device-notice.ts";

const notice = {
  body: "120 of 3,000 credits left.",
  deliveryId: "limit-1",
  title: "Nearly out of credits",
  urgency: "normal",
} as const;

test("only a queue that says it hands on to a device takes notices", async () => {
  const { layer, queue } = deviceQueue();
  const answers = Effect.gen(function* ask() {
    const results: boolean[] = [];
    for (const device of [true, false, undefined]) {
      queue.device = device;
      results.push(yield* deviceTakesNotices);
    }
    return results;
  });
  assert.deepEqual(
    await Effect.runPromise(
      answers.pipe(Effect.provide(layer.pipe(Layer.provideMerge(testLayer()))))
    ),
    [true, false, false]
  );
  assert.deepEqual(queue.handed, []);
});

test("an engine without the queue takes none, and a notice handed over anyway is not taken", async () => {
  const none = Effect.all([deviceTakesNotices, noticeToDevice(notice)]);
  assert.deepEqual(
    await Effect.runPromise(none.pipe(Effect.provide(testLayer()))),
    [false, false]
  );
});

test("a notice the queue has, or may have delivered, is not to be handed over again", async () => {
  const { layer, queue } = deviceQueue();
  const answers = [
    "accepted",
    "DeliveryPending",
    "DeliveryUnknown",
    "DeliveryExpired",
    "OutboxUnavailable",
    "NotificationLinkRefused",
    "NowhereToTell",
  ] as const;
  const taken = Effect.gen(function* handOver() {
    const results: boolean[] = [];
    for (const answer of answers) {
      queue.answer = answer;
      results.push(yield* noticeToDevice(notice));
    }
    return results;
  });
  assert.deepEqual(
    await Effect.runPromise(
      taken.pipe(Effect.provide(layer.pipe(Layer.provideMerge(testLayer()))))
    ),
    [true, true, true, true, false, false, false]
  );
  assert.deepEqual(queue.handed[0], notice);
});

test("after a take-back that failed the queue is left alone until the next look", async () => {
  const { layer, queue } = deviceQueue();
  const looks = Effect.gen(function* twoLooks() {
    const results: boolean[] = [];
    const first = takingBack();
    results.push(yield* first("limit-1"));
    queue.takesBack = false;
    results.push(yield* first("limit-2"), yield* first("limit-3"));
    queue.takesBack = true;
    results.push(yield* first("limit-3"), yield* takingBack()("limit-2"));
    return results;
  });
  assert.deepEqual(
    await Effect.runPromise(
      looks.pipe(Effect.provide(layer.pipe(Layer.provideMerge(testLayer()))))
    ),
    [true, false, false, false, true]
  );
  assert.deepEqual(queue.takenBack, ["limit-1", "limit-2", "limit-2"]);
});

test("an engine without the queue takes nothing back", async () => {
  assert.equal(
    await Effect.runPromise(
      takingBack()("limit-1").pipe(Effect.provide(testLayer()))
    ),
    false
  );
});
