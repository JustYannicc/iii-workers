// How soon connect hears of a kept account, and how long it can go without a word: its page calls one
// unchecked three hours after it was last told of it. However long the intervals are set, it is told
// before; and a long one saved is still taken, since a value the worker refused would cost every
// other setting.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { test, vi } from "vitest";

import { watchingHealth } from "../src/health.ts";
import { MOST_SWEEP_MINUTES, settings } from "../src/settings.ts";
import { sweeping } from "../src/sign-in-registry.ts";
import { LOGIN, PHONE } from "./bridge.ts";
import { world } from "./world.ts";
import type { World } from "./world.ts";

const MINUTE = 60_000;
/** What a person may have saved before: both intervals a day long, and choices of their own beside them. */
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

/** A world with one kept account whose login is connected. */
const withAccount = async (saved: Partial<typeof settings.schema.Type>) => {
  const w = await world({
    settings: Schema.decodeUnknownSync(settings.schema)(saved),
  });
  const login: World["wa"]["logins"][number] = {
    id: LOGIN,
    name: PHONE,
    state: { state_event: "CONNECTED" },
  };
  w.wa.logins.push(login);
  await w.keep("main");
  return { ...w, login };
};

/**
 * Runs the looks as the worker starts them, `looks` of them `every` minutes apart, and gives the
 * minute each report was heard at. `before` is told each look's minute before it happens.
 */
const heardOver = async (
  w: World,
  {
    before = () => {},
    every,
    looks,
  }: { before?: (minute: number) => void; every: number; looks: number }
) => {
  const heard: number[] = [];
  const looked = await w.run(
    Effect.scoped(
      Effect.gen(function* aWorkingDay() {
        const clock = yield* TestClock.testClockWith(Effect.succeed);
        yield* Layer.build(watchingHealth);
        for (let look = 1; look <= looks; look += 1) {
          // One look is over once it waits for the next.
          yield* Effect.promise(async () => {
            await vi.waitFor(
              () => {
                const { sleeps, timestamp } = clock.stateUnsafe();
                const next = timestamp + every * MINUTE;
                assert.ok(sleeps.some(([until]) => until === next));
              },
              { timeout: 10_000 }
            );
          });
          while (heard.length < w.reports.length) {
            heard.push(clock.stateUnsafe().timestamp / MINUTE);
          }
          before(look * every);
          yield* TestClock.adjust(`${every} minutes`);
        }
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  assert.equal(looked._tag, "Success", JSON.stringify(looked));
  return heard;
};

test("with the longest intervals, connect still hears of an account well within three hours", async () => {
  const w = await withAccount({ ...SAVED, healthMinutes: 60 });
  assert.deepEqual(
    await heardOver(w, { every: 60, looks: 8 }),
    [0, 120, 240, 360]
  );
});

test("a sign-out is told within five minutes, and an account that stays as it was once an hour", async () => {
  const w = await withAccount({});
  const heard = await heardOver(w, {
    before: (minute) => {
      if (minute === 65) {
        w.login.state = { state_event: "LOGGED_OUT" };
      }
    },
    every: 5,
    looks: 28,
  });
  assert.deepEqual(heard, [0, 60, 65, 125]);
  assert.deepEqual(
    w.reports.map(({ ok }) => ok),
    [true, true, false, false]
  );
});

/** What connect heard, as the minute, and the kind of what is wrong or that it works. */
const toldAt = (w: World, heard: readonly number[]) =>
  heard.map((minute, at) => [minute, w.reports[at]?.kind ?? "works"]);

test.each([
  ["CONNECTING", 10],
  ["TRANSIENT_DISCONNECT", 10],
  ["UNKNOWN_ERROR", 5],
])(
  "an account at %s is told as not reached after %i minutes, once, and as working when it is back",
  async (state, after) => {
    const w = await withAccount({});
    const heard = await heardOver(w, {
      before: (minute) => {
        if (minute === 5) {
          w.login.state = { state_event: state };
        }
        if (minute === 30) {
          w.login.state = { state_event: "CONNECTED" };
        }
      },
      every: 5,
      looks: 8,
    });
    assert.deepEqual(toldAt(w, heard), [
      [0, "works"],
      [5 + after, "service_unavailable"],
      [30, "works"],
    ]);
  }
);

test("an account that comes back in between is never told as not reached", async () => {
  const w = await withAccount({});
  const heard = await heardOver(w, {
    before: (minute) => {
      w.login.state = {
        state_event: minute % 10 === 5 ? "UNKNOWN_ERROR" : "CONNECTED",
      };
    },
    every: 5,
    looks: 10,
  });
  assert.deepEqual(toldAt(w, heard), [[0, "works"]]);
});

test("a look that breaks on what a bridge said does not end the looks", async () => {
  const w = await withAccount({});
  // A time no calendar holds.
  w.login.state = {
    error: "wa-phone-offline",
    state_event: "TRANSIENT_DISCONNECT",
    timestamp: 1e15,
  };
  const heard = await heardOver(w, {
    before: (minute) => {
      if (minute === 5) {
        w.login.state = { state_event: "CONNECTED" };
      }
    },
    every: 5,
    looks: 3,
  });
  assert.deepEqual(heard, [5]);
});

test("a day saved for the sweep still lets go of what is left within the hour", async () => {
  const w = await withAccount(SAVED);
  const swept = await w.run(
    Effect.scoped(
      Effect.gen(function* aSweep() {
        const clock = yield* TestClock.testClockWith(Effect.succeed);
        yield* Layer.build(sweeping);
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
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  assert.equal(swept._tag, "Success", JSON.stringify(swept));
});
