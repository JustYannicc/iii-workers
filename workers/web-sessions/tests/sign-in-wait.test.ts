// How the wait for a person ends, with a browser that cuts it short, refuses it or loses the tab.
import assert from "node:assert/strict";

import { Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { BrowserFailed, Browser } from "../src/browser.ts";
import type { Tab } from "../src/browser.ts";
import { watchTab } from "../src/sign-in-tab.ts";
import { waitForEnd } from "../src/sign-in-wait.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";

const MINUTE = 60_000;
const failing = Effect.fail(new BrowserFailed({ reason: "cut off" }));
const refused = Effect.fail(
  new BrowserFailed({ reason: "not yours", refused: true })
);

/** The end of a wait of 15 minutes, and how often the browser was asked for it. */
const endWith = async (
  handoff: (
    asked: number,
    left: number
  ) => Effect.Effect<boolean, BrowserFailed>,
  change: (tab: Tab) => Tab = (tab) => tab,
  others: Effect.Effect<"noticed" | "replaced"> = Effect.never
) => {
  const browser = fakeBrowser();
  let asked = 0;
  const end = await Effect.runPromise(
    Effect.gen(function* waits() {
      const opened = yield* (yield* Browser).open({
        ttlMs: 20 * MINUTE,
        visible: true,
      });
      const waiting = waitForEnd(
        watchTab(change(opened)),
        (_words, left) => {
          asked += 1;
          return handoff(asked, left);
        },
        others,
        15 * MINUTE
      );
      const fiber = yield* Effect.forkChild(waiting("Sign in"));
      for (let minute = 0; minute < 16; minute += 1) {
        yield* TestClock.adjust("1 minute");
      }
      return yield* Fiber.join(fiber);
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(browser.layer, TestClock.layer()))
    )
  );
  return { asked, end };
};

test("a browser that ends every wait after 30 seconds is asked again until the time is up", async () => {
  const { asked, end } = await endWith((_n, left) =>
    Effect.sleep(Math.min(left, 30_000)).pipe(Effect.as(false))
  );
  assert.equal(end, "over");
  assert.equal(asked, 30);
});

test("a hand-off the browser refused is asked for again while the tab is there", async () => {
  const { asked, end } = await endWith((n) =>
    n < 3 ? failing : Effect.succeed(true)
  );
  assert.deepEqual({ asked, end }, { asked: 3, end: "pressed" });
});

test("a hand-off refused because the tab is gone says the tab was closed", async () => {
  const { end } = await endWith(
    () => failing,
    (tab) => ({ ...tab, probe: () => failing, listed: Effect.succeed(false) })
  );
  assert.equal(end, "closed");
});

test("a tab that is still listed is interrupted, not closed, after the hand-off", async () => {
  const { asked, end } = await endWith(
    () => Effect.succeed(false),
    (tab) => ({
      ...tab,
      probe: () => refused,
      listed: Effect.succeed(true),
    })
  );
  assert.deepEqual({ asked, end }, { asked: 1, end: "interrupted" });
});

test("one look that a moving page cut off does not close the sign-in", async () => {
  let looks = 0;
  const { end } = await endWith(
    (n) => Effect.sleep(30_000).pipe(Effect.as(n > 1)),
    (tab) => ({
      ...tab,
      probe: (...given) =>
        Effect.suspend(() => {
          looks += 1;
          return looks === 1 ? failing : tab.probe(...given);
        }),
    })
  );
  assert.equal(end, "pressed");
});

test("iii goes on looking while the browser refuses every hand-off", async () => {
  const { end } = await endWith(
    () => failing,
    (tab) => tab,
    Effect.sleep("5 seconds").pipe(Effect.as("noticed" as const))
  );
  assert.equal(end, "noticed");
});
