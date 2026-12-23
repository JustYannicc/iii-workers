// How long a kept account can be without a word to connect: connect's page calls one unchecked three
// hours after it was last told of it. However long the two intervals are set, it is told before; and
// a long one saved is still taken, since a value the worker refused would cost every other setting.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { test, vi } from "vitest";

import { MOST_SWEEP_MINUTES, settings } from "../src/settings.ts";
import { sweeping } from "../src/sign-in-registry.ts";
import { LOGIN, PHONE } from "./bridge.ts";
import { world } from "./world.ts";

const MINUTE = 60_000;
/** What a person may have saved: both intervals a day long, and choices of their own beside them. */
const SAVED = {
  events: false,
  foundSeconds: 1,
  mostWaiting: 777,
  reportMinutes: 1440,
  sweepMinutes: 1440,
};

test("a day saved for both intervals leaves every other setting as it was saved", () => {
  const read = Schema.decodeUnknownSync(settings.schema)(SAVED);
  const usual = Schema.decodeUnknownSync(settings.schema)({});
  assert.deepEqual(read, { ...usual, ...SAVED });
});

test("with a day saved for both, connect still hears of an account well within three hours", async () => {
  const w = await world({
    settings: Schema.decodeUnknownSync(settings.schema)(SAVED),
  });
  w.wa.logins.push({
    id: LOGIN,
    name: PHONE,
    state: { state_event: "CONNECTED" },
  });
  await w.keep("main");
  const heard: number[] = [];
  const swept = await w.run(
    Effect.scoped(
      Effect.gen(function* aWorkingDay() {
        const clock = yield* TestClock.testClockWith(Effect.succeed);
        yield* Layer.build(sweeping);
        for (let sweep = 0; sweep < 8; sweep += 1) {
          // One sweep is over once it waits for the next.
          yield* Effect.promise(async () => {
            await vi.waitFor(
              () => {
                const { sleeps, timestamp } = clock.stateUnsafe();
                const next = timestamp + MOST_SWEEP_MINUTES * MINUTE;
                assert.ok(sleeps.some(([until]) => until === next));
              },
              { timeout: 10_000 }
            );
          });
          while (heard.length < w.reports.length) {
            heard.push(clock.stateUnsafe().timestamp / MINUTE);
          }
          yield* TestClock.adjust(`${MOST_SWEEP_MINUTES} minutes`);
        }
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  assert.equal(swept._tag, "Success", JSON.stringify(swept));
  assert.deepEqual(heard, [0, 120, 240, 360]);
});
