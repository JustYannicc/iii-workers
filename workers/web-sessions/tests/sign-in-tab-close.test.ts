import assert from "node:assert/strict";

import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { asUnit } from "iii-effect";
import { test } from "vitest";

import { whatIsLeft } from "../src/sign-in-banner.ts";
import { watchTab } from "../src/sign-in-tab.ts";
import { pressable, waitForEnd } from "../src/sign-in-wait.ts";
import { browser, ttlMs } from "./stand-in/held-browser.ts";
import { describeStandIn } from "./stand-in/site.ts";

test.each([false, true])(
  "replacement ends only our request and checks the tab is gone (late id %s)",
  async (late) => {
    const b = browser();
    b.state.delayId = late;
    await b.run(
      Effect.gen(function* replace() {
        assert.equal(yield* b.replace, "replaced");
        yield* TestClock.adjust(ttlMs);
      })
    );
    assert.deepEqual(b.calls, [
      "stop opened",
      "confirm our-request",
      "stop opened",
      "list",
    ]);
    assert.equal(b.state.open, false);
  }
);

test("a takeover outlasts confirmation and the sign-in answer", async () => {
  const b = browser();
  b.state.taken = true;
  await b.run(
    Effect.gen(function* take() {
      assert.equal(yield* b.replace, "replaced");
      yield* TestClock.adjust(20_000);
      assert.equal(b.state.open, true);
      assert.equal(b.state.asked, false);
      b.state.taken = false;
      yield* TestClock.adjust(40_000);
    })
  );
  assert.equal(b.state.open, false);
  assert.equal(b.calls.filter((call) => call.startsWith("confirm")).length, 1);
  assert.ok(b.stops.length > 5);
  assert.deepEqual(b.warnings, []);
});

test("the sign-in answers before a slow stop and shutdown cancels retries", async () => {
  const b = browser();
  b.state.slow = true;
  b.state.stays = true;
  await b.run(
    Effect.gen(function* answer() {
      assert.equal(yield* b.replace, "replaced");
      yield* b.releaseStop;
      yield* TestClock.adjust(100);
      assert.ok(b.calls.includes("list"));
    })
  );
  assert.deepEqual(b.warnings, []);
});

test("a tab that refused once is closed on the next try", async () => {
  const b = browser();
  b.state.refused = true;
  await b.run(
    Effect.gen(function* retry() {
      yield* Effect.scoped(b.open);
      yield* TestClock.adjust(ttlMs);
    })
  );
  assert.deepEqual(b.calls, ["stop opened", "list", "stop opened", "list"]);
  assert.equal(b.state.open, false);
});

test("a tab still listed past the two-minute grace leaves one neutral failure", async () => {
  const b = browser();
  b.state.stays = true;
  await b.run(
    Effect.gen(function* expiry() {
      yield* Effect.scoped(Effect.andThen(b.open, TestClock.adjust(10_000)));
      yield* TestClock.adjust(170_000);
      assert.equal(b.warnings.length, 0);
      yield* TestClock.adjust(ttlMs);
    })
  );
  assert.equal(b.stops.at(-1), ttlMs + 125_000);
  assert.ok(b.stops.length > 5);
  const gaps = b.stops
    .slice(1)
    .map((time, index) => time - (b.stops[index] ?? 0));
  assert.ok(Math.max(...gaps) > Math.min(...gaps));
  assert.deepEqual(
    b.warnings.map((event) => event.failure),
    ["TabStillOpen"]
  );
  assert.doesNotMatch(
    JSON.stringify(b.warnings),
    /opened|page in use|our-request|Sign in/u
  );
});

test.each([true, false])(
  "a free tab closes on the first try (older browser %s)",
  async (older) => {
    const b = browser(older);
    await b.run(
      Effect.gen(function* free() {
        yield* older ? b.replace : Effect.scoped(b.open);
        yield* TestClock.adjust(ttlMs);
      })
    );
    assert.deepEqual(b.calls, ["stop opened", "list"]);
    assert.equal(b.state.open, false);
  }
);

test("time running out ends the request before the last look", async () => {
  const b = browser();
  await b.run(
    Effect.gen(function* over() {
      const tab = yield* b.open;
      const wait = yield* Effect.forkChild(b.wait(tab, false));
      yield* b.asked;
      yield* TestClock.adjust(9000);
      assert.deepEqual(b.calls, []);
      yield* TestClock.adjust(2000);
      assert.equal(yield* Fiber.join(wait), "over");
      assert.deepEqual(b.calls, ["confirm our-request", "look"]);
    }).pipe(Effect.scoped, Effect.ensuring(TestClock.adjust(ttlMs)))
  );
});

test("a held page is distinct from a failed script or a successful act", async () => {
  const b = browser();
  b.state.taken = true;
  await b.run(
    Effect.gen(function* heldPage() {
      const tab = yield* b.open;
      for (const attempt of [
        tab.probe({}).pipe(Effect.asVoid),
        tab.go("about:blank").pipe(Effect.asVoid),
        tab.click({ x: 0, y: 0 }),
        tab.type("a"),
        tab.press("Tab"),
        tab.setCookies([{ name: "example", value: "a" }]),
      ]) {
        const failure = yield* Effect.flip(attempt);
        assert.equal(failure.held, true);
        assert.equal(failure.refused, undefined);
      }
      b.state.taken = false;
    }).pipe(Effect.scoped, Effect.ensuring(TestClock.adjust(ttlMs)))
  );
});

test("after noticing on an older browser one press answers the next request", async () => {
  const b = browser(true);
  await b.run(
    Effect.gen(function* noticed() {
      const tab = watchTab(yield* b.open);
      const button = yield* pressable(tab);
      const first = waitForEnd(tab, button.handoff, b.noticed, 10_000);
      assert.equal(yield* first("Sign in"), "noticed");
      const plan = yield* whatIsLeft(
        tab,
        describeStandIn("https://shop.example.com"),
        {
          answer: "unknown",
          checked: "unanswered",
          reason: { why: "check_refused", fix: undefined, status: undefined },
        },
        Effect.void,
        { end: "noticed", early: false, seemsIn: true }
      ).pipe(asUnit("test::noticed", {}));
      assert.ok(plan.next === "ask");
      assert.deepEqual(b.calls, ["confirm by tab", "look"]);
      assert.equal(yield* tab.confirm, false);
      const next = yield* Effect.forkChild(tab.handoff(plan.words, 10_000));
      yield* b.askedAgain;
      assert.equal(yield* tab.confirm, true);
      yield* TestClock.adjust(10_000);
      assert.equal(yield* Fiber.join(next), true);
      assert.deepEqual(b.calls, ["confirm by tab", "look", "confirm by tab"]);
    }).pipe(Effect.scoped, Effect.ensuring(TestClock.adjust(ttlMs)))
  );
});

test("shutdown waits for the first stop to answer", async () => {
  const b = browser();
  b.state.yieldStop = true;
  await b.run(Effect.scoped(b.open));
  assert.equal(b.state.open, false);
  assert.deepEqual(b.calls, ["stop opened"]);
});
