// The way back: a build that does not start is not handed again for a day, the last one that did is.
import assert from "node:assert/strict";

import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import { call, memoryState } from "iii-effect";
import { fire } from "iii-effect-adapters/testing/schedule";
import { test } from "vitest";

import { launch, status } from "../src/contracts.ts";
import { look } from "../src/offered.ts";
import { started } from "../src/starts.ts";
import { publish, releases, run } from "./support.ts";
import type { Run } from "./support.ts";

const V1 = "159.0.8154.58.1";
const V2 = "160.0.8200.10.1";
const V3 = "160.0.8200.10.2";

type Went = ReturnType<NonNullable<Run["launched"]>>;

interface Last {
  went: Went;
  /** How often the browser was asked to start anew. */
  renewed: number;
}

/** A browser whose newest build can fail, on a worker that follows CloakHQ or is pinned. */
const world = (pinned?: string) => {
  const r = releases();
  r.latest = V1;
  for (const [version, sum] of [
    [V1, "1"],
    [V2, "2"],
    [V3, "3"],
  ] as const) {
    publish(r, version, sum.repeat(64));
  }
  const last: Last = {
    renewed: 0,
    went: { build: "", state: "unasked", timestamp: 0 },
  };
  const options: Run = {
    launched: () => last.went,
    pinned: pinned ?? "",
    releases: r,
    renews: () => {
      last.renewed += 1;
      return { renewed: false, reason: "in_use" };
    },
    state: memoryState(),
  };
  /** The browser starts, and the worker asks how it went. Answers the version it was handed. */
  const start = (how: Omit<Went, "build" | "timestamp">) =>
    Effect.gen(function* starting() {
      const reply = yield* call(launch, {
        arch: "x86_64",
        headless: true,
        os: "linux",
      });
      assert.ok("build" in reply);
      const timestamp = yield* Clock.currentTimeMillis;
      last.went = { ...how, build: reply.build.id, timestamp };
      yield* TestClock.adjust("2 minutes");
      yield* fire(started, new Date(yield* Clock.currentTimeMillis));
      return reply.build.id.split("-")[1];
    });
  return { last, options, r, start };
};
const works = { state: "launched" };
const fails = { code: "launch_failed", exit_code: 1, state: "failed" };

test("a new build that does not start gives way to the one before, for a day", async () => {
  const { options, r, start } = world();
  await run(
    options,
    Effect.gen(function* backAndAgain() {
      assert.equal(yield* start(works), V1);
      r.latest = V2;
      yield* TestClock.adjust("2 hours");
      assert.equal(yield* start(fails), V2);
      assert.equal(yield* start(works), V1);
      const held = yield* call(status, {});
      assert.equal(held.current?.version, V1);
      assert.equal(held.held_back?.version, V2);
      yield* TestClock.adjust("20 hours");
      assert.equal(yield* start(works), V1);
      yield* TestClock.adjust("4 hours");
      // Tried once more, and this time it starts: nothing is held back any longer.
      assert.equal(yield* start(works), V2);
      assert.equal(yield* start(works), V2);
      assert.equal((yield* call(status, {})).held_back, undefined);
    })
  );
});

test("another new build is tried at once, and the way back leads past the one that failed", async () => {
  const { options, r, start } = world();
  await run(
    options,
    Effect.gen(function* twoBad() {
      yield* start(works);
      r.latest = V2;
      yield* TestClock.adjust("2 hours");
      assert.equal(yield* start(fails), V2);
      r.latest = V3;
      yield* TestClock.adjust("2 hours");
      assert.equal(yield* start(fails), V3);
      assert.equal(yield* start(works), V1);
    })
  );
});

test("the way back outlives a restart of the worker", async () => {
  const { options, r, start } = world();
  await run(options, start(works));
  r.latest = V2;
  await run(options, Effect.andThen(TestClock.adjust("2 hours"), start(fails)));
  const { result } = await run(
    options,
    Effect.andThen(TestClock.adjust("3 hours"), start(works))
  );
  assert.equal(result, V1);
});

test("what says nothing of the build holds nothing back", async () => {
  const cases: (readonly [string, Omit<Went, "build" | "timestamp">])[] = [
    ["sessions in use", { ...fails, exit_code: 76 }],
    ["a refused key", { ...fails, exit_code: 77 }],
    ["CloakHQ out of reach", { ...fails, exit_code: 78 }],
    ["a folder it can't use", { ...fails, exit_code: 79 }],
    ["still downloading", { state: "installing" }],
    ["not asked", { code: "unavailable", state: "failed" }],
  ];
  await Promise.all(
    cases.map(async ([why, how]) => {
      const { options, r, start } = world();
      await run(
        options,
        Effect.gen(function* notTheBuild() {
          yield* start(works);
          r.latest = V2;
          yield* TestClock.adjust("2 hours");
          assert.equal(yield* start(how), V2, why);
          assert.equal(yield* start(works), V2, why);
        })
      );
    })
  );
});

test("an earlier launch, no answer and a pinned version swap nothing", async () => {
  const early = world();
  await run(
    early.options,
    Effect.gen(function* staleAnswer() {
      yield* early.start(works);
      early.r.latest = V2;
      yield* TestClock.adjust("2 hours");
      const reply = yield* call(launch, {
        arch: "x86_64",
        headless: true,
        os: "linux",
      });
      assert.ok("build" in reply);
      early.last.went = { ...fails, build: reply.build.id, timestamp: 1 };
      yield* TestClock.adjust("2 minutes");
      yield* fire(started, new Date(yield* Clock.currentTimeMillis));
      assert.equal(yield* early.start(works), V2);
    })
  );
  const fixed = world(V2);
  await run(
    fixed.options,
    Effect.gen(function* pinnedStays() {
      assert.equal(yield* fixed.start(fails), V2);
      assert.equal(yield* fixed.start(works), V2);
    })
  );
  const { launched: _none, ...silent } = world().options;
  await run(
    silent,
    Effect.gen(function* noAnswer() {
      const ask = call(launch, { arch: "x86_64", headless: true, os: "linux" });
      yield* ask;
      assert.ok("build" in (yield* ask));
    })
  );
});

test("a browser that runs on with an old build is asked hourly to start anew, and not for one that is held back", async () => {
  const { last, options, r, start } = world();
  const looks = Effect.gen(function* hourly() {
    yield* TestClock.adjust("61 minutes");
    yield* fire(look, new Date(yield* Clock.currentTimeMillis));
  });
  await run(
    options,
    Effect.gen(function* renewing() {
      yield* start(works);
      yield* looks;
      assert.equal(last.renewed, 0);
      r.latest = V2;
      yield* looks;
      yield* looks;
      assert.equal(last.renewed, 2);
      assert.equal(yield* start(fails), V2);
      assert.equal(yield* start(works), V1);
      yield* looks;
      assert.equal(last.renewed, 2);
      r.latest = V3;
      yield* looks;
      assert.equal(last.renewed, 3);
    })
  );
});
