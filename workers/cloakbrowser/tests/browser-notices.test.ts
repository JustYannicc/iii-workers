// What the person hears of a browser that does not stay up to date by itself.
import assert from "node:assert/strict";

import { Clock, Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, memoryState } from "iii-effect";
import { fire } from "iii-effect-adapters/testing/schedule";
import { test } from "vitest";

import { launch } from "../src/contracts.ts";
import { look } from "../src/offered.ts";
import { started } from "../src/starts.ts";
import { publish, releases, run } from "./support.ts";
import type { Run } from "./support.ts";

const V1 = "159.0.8154.58.1";
const V2 = "160.0.8200.10.1";
const V3 = "160.0.8200.10.2";

const sentAs = Schema.decodeUnknownSync(
  Schema.Struct({
    body: Schema.String,
    deliveryId: Schema.String,
    title: Schema.String,
    urgency: Schema.String,
  })
);

const lookAfter = (hours: number) =>
  Effect.gen(function* looking() {
    yield* TestClock.adjust(`${hours} hours`);
    yield* fire(look, new Date(yield* Clock.currentTimeMillis));
  });

const IN_USE = { reason: "a tab is in use", renewed: false };

/** A browser that started on V1, with V2 and V3 to come out. */
const world = (renewal = IN_USE) => {
  const r = releases();
  r.latest = V1;
  for (const [version, sum] of [
    [V1, "1"],
    [V2, "2"],
    [V3, "3"],
  ] as const) {
    publish(r, version, sum.repeat(64));
  }
  const browser: ReturnType<NonNullable<Run["launched"]>> & {
    build: string;
    state: string;
    timestamp: number;
  } = { build: "", state: "launched", timestamp: 0 };
  const notify: NonNullable<Run["notify"]> = {
    device: true,
    down: false,
    sent: [],
    withdrawn: [],
  };
  const options: Run = {
    launched: () => browser,
    notify,
    releases: r,
    renews: () => renewal,
    state: memoryState(),
  };
  const ask = Effect.gen(function* asking() {
    const reply = yield* call(launch, {
      arch: "x86_64",
      headless: true,
      os: "linux",
    });
    assert.ok("build" in reply);
    browser.timestamp = yield* Clock.currentTimeMillis;
    return reply.build.id;
  });
  const start = ask.pipe(
    Effect.tap((build) =>
      Effect.sync(() => {
        browser.build = build;
      })
    )
  );
  return {
    ask,
    browser,
    lookAfter,
    notify,
    options,
    r,
    /** The titles the person was told, in order. */
    said: () => notify.sent.map((notice) => sentAs(notice).title),
    start,
  };
};
const RESTART = "iii's browser needs a restart for an update";
const STAYS = "The newer browser doesn't start, the old one stays";
const UNSURE = "iii can't tell whether its browser is up to date";

test("a browser in use on an old build is said after a week, then weekly, until it starts anew", async () => {
  const w = world();
  await run(
    w.options,
    Effect.gen(function* weeks() {
      yield* w.start;
      w.r.latest = V2;
      yield* w.lookAfter(2);
      yield* w.lookAfter(160);
      assert.deepEqual(w.said(), []);
      yield* w.lookAfter(9);
      assert.deepEqual(w.said(), [RESTART]);
      // A further release does not begin the week again, nor say it at once.
      w.r.latest = V3;
      yield* w.lookAfter(100);
      assert.deepEqual(w.said(), [RESTART]);
      yield* w.lookAfter(69);
      yield* w.lookAfter(169);
      assert.deepEqual(w.said(), [RESTART, RESTART, RESTART]);
      const ids = w.notify.sent.map((notice) => sentAs(notice).deliveryId);
      assert.equal(new Set(ids).size, 3);
      // Each reminder takes the place of the one before.
      assert.equal(w.notify.withdrawn.length, 2);
      yield* w.start;
      yield* w.lookAfter(2);
      assert.deepEqual(
        w.notify.withdrawn,
        ids.map((deliveryId) => ({ deliveryId }))
      );
      assert.equal(w.notify.sent.length, 3);
    })
  );
});

test("a notice names versions and no address", async () => {
  const w = world();
  await run(
    w.options,
    Effect.gen(function* words() {
      yield* w.start;
      w.r.latest = V2;
      yield* w.lookAfter(2);
      yield* w.lookAfter(169);
    })
  );
  const [first] = w.notify.sent.map((notice) => sentAs(notice));
  assert.ok(first);
  assert.ok(first.body.includes(V1) && first.body.includes(V2));
  // The browser's own reason stays out of it.
  assert.doesNotMatch(JSON.stringify(first), /:\/\/|www\.|a tab is in use/u);
});

test("a build that does not start is said once, and never as a restart", async () => {
  const w = world();
  await run(
    w.options,
    Effect.gen(function* broken() {
      yield* w.start;
      const old = w.browser.build;
      w.r.latest = V2;
      yield* TestClock.adjust("2 hours");
      // The browser tries V2, which fails; then it goes on with V1.
      w.browser.build = yield* w.ask;
      Object.assign(w.browser, {
        code: "launch_failed",
        exit_code: 1,
        state: "failed",
      });
      yield* TestClock.adjust("2 minutes");
      yield* fire(started, new Date(yield* Clock.currentTimeMillis));
      Object.assign(w.browser, { build: old, state: "launched" });
      yield* w.lookAfter(1);
      assert.deepEqual(w.said(), [STAYS]);
      yield* w.lookAfter(169);
      yield* w.lookAfter(169);
      assert.deepEqual(w.said(), [STAYS]);
      // Another build is out: that one may start, and its week begins with it.
      w.r.latest = V3;
      yield* w.lookAfter(2);
      assert.equal(w.notify.withdrawn.length, 1);
      assert.deepEqual(w.said(), [STAYS]);
      yield* w.lookAfter(169);
      assert.deepEqual(w.said(), [STAYS, RESTART]);
    })
  );
});

test("a week in which nobody says which build runs is said once, and a day is not", async () => {
  const w = world();
  await run(
    w.options,
    Effect.gen(function* silence() {
      yield* w.start;
      w.browser.state = "failed";
      yield* w.lookAfter(2);
      yield* w.lookAfter(24);
      w.browser.state = "launched";
      yield* w.lookAfter(2);
      w.browser.state = "failed";
      yield* w.lookAfter(160);
      yield* w.lookAfter(24);
      assert.deepEqual(w.said(), []);
      yield* w.lookAfter(169);
      yield* w.lookAfter(169);
      assert.deepEqual(w.said(), [UNSURE]);
      w.browser.state = "launched";
      yield* w.lookAfter(2);
      assert.equal(w.notify.withdrawn.length, 1);
    })
  );
});

test("a notice that did not go out is sent at a later look, and a restart of this worker sends none twice", async () => {
  const w = world();
  await run(
    w.options,
    Effect.gen(function* later() {
      yield* w.start;
      w.r.latest = V2;
      yield* w.lookAfter(2);
      w.notify.device = false;
      yield* w.lookAfter(169);
      w.notify.device = true;
      w.notify.down = true;
      yield* w.lookAfter(2);
      assert.deepEqual(w.said(), []);
      w.notify.down = false;
      yield* w.lookAfter(2);
      assert.deepEqual(w.said(), [RESTART]);
    })
  );
  await run(
    w.options,
    Effect.andThen(TestClock.adjust("177 hours"), w.lookAfter(1))
  );
  assert.deepEqual(w.said(), [RESTART]);
});

test("a browser that starts anew by itself is no cause for a notice", async () => {
  const w = world({ reason: "", renewed: true });
  await run(
    w.options,
    Effect.gen(function* renewing() {
      yield* w.start;
      w.r.latest = V2;
      yield* w.lookAfter(2);
      yield* w.lookAfter(169);
    })
  );
  assert.deepEqual(w.said(), []);
});
