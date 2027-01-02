import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { memoryState, testLayer } from "iii-effect";
import { test } from "vitest";

import { Activity, activityLive } from "../src/activity.ts";

test("the first check after a restart remembers which decks had cards due", async () => {
  const state = memoryState();
  const check = async (today: number, due: boolean) =>
    await Effect.runPromise(
      Effect.gen(function* checkRun() {
        const activity = yield* Activity;
        return yield* activity.swap({ decks: { a: due }, today });
      }).pipe(Effect.provide(Layer.merge(activityLive, testLayer({ state }))))
    );
  assert.equal(await check(1, false), undefined);
  assert.deepEqual(await check(2, true), { decks: { a: false }, today: 1 });
  assert.deepEqual(await check(2, true), { decks: { a: true }, today: 2 });
});
