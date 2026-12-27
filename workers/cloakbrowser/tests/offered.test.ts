// Which version a build is, and since when a newer one is out: what the account's row on Connections
// says of a browser that goes on with an old one.
import assert from "node:assert/strict";

import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import { call, memoryState } from "iii-effect";
import { fire } from "iii-effect-adapters/testing/schedule";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import { buildVersion, launch } from "../src/contracts.ts";
import { look } from "../src/offered.ts";
import { publish, releases, run } from "./support.ts";

const V1 = "159.0.8154.58.1";
const V2 = "159.0.8154.58.4";
const V10 = "159.0.8154.58.10";
const idOf = (version: string, sum: string, tag = "linux-x64") =>
  `cloakbrowser-${version}-${tag}-${sum.repeat(12)}`;

const starts = call(launch, { arch: "x86_64", headless: true, os: "linux" });

/** One run of the hourly job, at the time it is in the test: two ticks of one time are one run. */
const looks = Effect.gen(function* hourly() {
  yield* fire(look, new Date(yield* Clock.currentTimeMillis));
});

/** A record as the look keeps it, whose texts can be anything where another worker wrote it. */
interface Noted {
  readonly looked_at: string;
  readonly offered: string;
  readonly pinned: string;
  readonly seen: readonly {
    readonly since: string;
    readonly version: string;
  }[];
}

/** How often CloakHQ was asked which build is the latest. */
const askedLatest = (r: ReturnType<typeof releases>) =>
  r.asked.filter((each) => each.startsWith("latest:")).length;

/** What the look has noted, written as another worker could. */
const noting = (value: Noted) =>
  call(stateSet, {
    key: "offered/linux-x64",
    scope: "cloakbrowser",
    value: JSON.stringify(value),
  });

const world = () => {
  const r = releases();
  r.latest = V1;
  publish(r, V1, "1".repeat(64));
  publish(r, V2, "2".repeat(64));
  publish(r, V10, "a".repeat(64));
  return r;
};

test("a build that runs on is behind from when a newer version was first seen, also after a restart, until the browser starts with that one", async () => {
  const r = world();
  const state = memoryState();
  const first = await run(
    { releases: r, state },
    Effect.gen(function* aDay() {
      const started = yield* starts;
      assert.ok("build" in started);
      yield* looks;
      const newest = yield* call(buildVersion, { build: started.build.id });
      r.latest = V2;
      yield* TestClock.adjust("61 minutes");
      yield* looks;
      const behind = yield* call(buildVersion, { build: started.build.id });
      // Every later look finds the same one: the first time counts.
      yield* TestClock.adjust("5 hours");
      yield* looks;
      const later = yield* call(buildVersion, { build: started.build.id });
      return { behind, id: started.build.id, later, newest };
    })
  );
  const { behind, id, later, newest } = first.result;
  assert.equal(id, idOf(V1, "1"));
  assert.deepEqual(newest, { version: V1 });
  assert.deepEqual(behind, {
    newer: { since: "1970-01-01T01:01:00.000Z", version: V2 },
    version: V1,
  });
  assert.deepEqual(later, behind);

  const after = await run(
    { releases: r, state },
    Effect.gen(function* anotherDay() {
      yield* TestClock.adjust("20 hours");
      yield* looks;
      const still = yield* call(buildVersion, { build: id });
      const again = yield* starts;
      assert.ok("build" in again);
      return {
        now: yield* call(buildVersion, { build: again.build.id }),
        still,
      };
    })
  );
  assert.deepEqual(after.result.still, behind);
  assert.deepEqual(after.result.now, { version: V2 });
});

test("a further release does not begin the day again: it counts from the first one the browser misses", async () => {
  const r = world();
  publish(r, "160.0.1.1", "6".repeat(64));
  const { result } = await run(
    { releases: r },
    Effect.gen(function* playing() {
      yield* starts;
      yield* looks;
      r.latest = V2;
      yield* TestClock.adjust("2 hours");
      yield* looks;
      r.latest = "160.0.1.1";
      yield* TestClock.adjust("20 hours");
      yield* looks;
      return {
        // It has the first of the two, and misses only the last.
        one: yield* call(buildVersion, { build: idOf(V2, "2") }),
        two: yield* call(buildVersion, { build: idOf(V1, "1") }),
      };
    })
  );
  assert.deepEqual(result.two.newer, {
    since: "1970-01-01T02:00:00.000Z",
    version: "160.0.1.1",
  });
  assert.deepEqual(result.one.newer, {
    since: "1970-01-01T22:00:00.000Z",
    version: "160.0.1.1",
  });
});

test("a version that goes and comes back keeps the time it was first seen", async () => {
  const r = world();
  const { result } = await run(
    { releases: r },
    Effect.gen(function* playing() {
      yield* starts;
      for (const latest of [V2, V1, V2]) {
        r.latest = latest;
        yield* TestClock.adjust("2 hours");
        yield* looks;
      }
      return yield* call(buildVersion, { build: idOf(V1, "1") });
    })
  );
  assert.equal(result.newer?.since, "1970-01-01T02:00:00.000Z");
});

/** How often a day of hourly looks asks CloakHQ which build is the latest. */
const askedIn = async (minutes: number, latest: string | undefined) => {
  const r = world();
  await run(
    { releases: r, settings: { check_every_minutes: minutes } },
    Effect.gen(function* aDay() {
      yield* starts;
      // Past the launch's own interval, so that every look goes by the look's own.
      yield* TestClock.adjust(`${minutes} minutes`);
      r.latest = latest;
      r.asked.length = 0;
      for (let hour = 0; hour < 24; hour += 1) {
        yield* TestClock.adjust("1 hour");
        yield* looks;
      }
    })
  );
  return askedLatest(r);
};

test("CloakHQ is asked no more often than check_every_minutes says, a failed look included", async () => {
  assert.equal(await askedIn(60, V1), 24);
  assert.equal(await askedIn(360, V1), 4);
  assert.equal(await askedIn(360, undefined), 4);
  assert.equal(await askedIn(10_080, V1), 1);
});

test("what was on offer for another pin is not said, and the pinned one is once a look has seen it", async () => {
  const r = world();
  const state = memoryState();
  const asks = call(buildVersion, { build: idOf(V1, "1") });
  const behindAfter = async (hours: number, pinned = "") => {
    const { result } = await run(
      { pinned, releases: r, state },
      Effect.gen(function* pins() {
        yield* TestClock.adjust(`${hours} hours`);
        const before = yield* asks;
        yield* looks;
        const after = yield* asks;
        return [before.newer?.version, after.newer?.version];
      })
    );
    return result;
  };
  await run({ releases: r, state }, starts);
  r.latest = V10;
  assert.deepEqual(await behindAfter(2), [undefined, V10]);
  // Within the interval: the pin alone makes the next look due, and so does taking it away.
  assert.deepEqual(await behindAfter(2, V2), [undefined, V2]);
  assert.deepEqual(await behindAfter(2), [undefined, V10]);
});

test("only a record of the look's own shape is read", async () => {
  const state = memoryState();
  const r = world();
  const behind = async (noted: Noted) => {
    const { result } = await run(
      { releases: r, state },
      Effect.gen(function* reads() {
        yield* noting(noted);
        return yield* call(buildVersion, { build: idOf(V1, "1") });
      })
    );
    return result;
  };
  const time = "2026-12-20T00:00:00.000Z";
  const own = {
    looked_at: time,
    offered: V2,
    pinned: "",
    seen: [{ since: time, version: V2 }],
  };
  assert.deepEqual(await behind(own), {
    newer: { since: time, version: V2 },
    version: V1,
  });
  for (const other of [
    { ...own, seen: [{ since: "a while ago", version: V2 }] },
    { ...own, offered: "999.call.us" },
    { ...own, seen: [...own.seen, { since: time, version: "999.call.us" }] },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one record at a time
    assert.deepEqual(await behind(other), { version: V1 });
  }
});

test("a time noted while the clock ran ahead is now's, and a look of the future holds up none", async () => {
  const r = world();
  r.latest = V2;
  const { result } = await run(
    { releases: r },
    Effect.gen(function* playing() {
      yield* starts;
      const ahead = "2030-01-01T00:00:00.000Z";
      yield* noting({
        looked_at: ahead,
        offered: V2,
        pinned: "",
        seen: [{ since: ahead, version: V2 }],
      });
      yield* TestClock.adjust("2 hours");
      yield* looks;
      return yield* call(buildVersion, { build: idOf(V1, "1") });
    })
  );
  assert.equal(result.newer?.since, "1970-01-01T02:00:00.000Z");
});

test("a look a little early is due all the same, and one right after a launch leaves the asking to the next", async () => {
  const r = world();
  const { result } = await run(
    { releases: r },
    Effect.gen(function* playing() {
      yield* starts;
      yield* TestClock.adjust("30 seconds");
      yield* looks;
      const afterLaunch = askedLatest(r);
      yield* TestClock.adjust("1 hour");
      yield* looks;
      const anHourOn = askedLatest(r);
      yield* TestClock.adjust("3570 seconds");
      yield* looks;
      return [afterLaunch, anHourOn, askedLatest(r)];
    })
  );
  assert.deepEqual(result, [1, 2, 3]);
});

test("a newer version is seen though the last launch asked in vain", async () => {
  const r = world();
  const { result } = await run(
    { releases: r, settings: { check_every_minutes: 10_080 } },
    Effect.gen(function* playing() {
      yield* starts;
      r.latest = undefined;
      yield* TestClock.adjust("8 days");
      yield* starts;
      // Right after it nothing is asked, which counts as no look: else the next came a week later.
      yield* TestClock.adjust("30 seconds");
      yield* looks;
      r.latest = V2;
      yield* TestClock.adjust("1 hour");
      yield* looks;
      return yield* call(buildVersion, { build: idOf(V1, "1") });
    })
  );
  assert.equal(result.newer?.version, V2);
});

test("versions are compared as numbers, and one CloakHQ goes back to is no newer one", async () => {
  const r = world();
  r.latest = V10;
  const { result } = await run(
    { releases: r },
    Effect.gen(function* playing() {
      yield* starts;
      yield* TestClock.adjust("2 hours");
      yield* looks;
      const old = yield* call(buildVersion, { build: idOf(V2, "2") });
      const newest = yield* call(buildVersion, { build: idOf(V10, "a") });
      r.latest = V2;
      yield* TestClock.adjust("2 hours");
      yield* looks;
      return {
        back: yield* call(buildVersion, { build: idOf(V10, "a") }),
        newest,
        old,
      };
    })
  );
  assert.equal(result.old.newer?.version, V10);
  assert.deepEqual(result.newest, { version: V10 });
  assert.deepEqual(result.back, { version: V10 });
});

test("a look CloakHQ does not answer, or whose build is not signed, takes nothing back and notes nothing", async () => {
  const r = world();
  const { result } = await run(
    { releases: r },
    Effect.gen(function* playing() {
      yield* starts;
      r.latest = V2;
      yield* TestClock.adjust("2 hours");
      yield* looks;
      const known = yield* call(buildVersion, { build: idOf(V1, "1") });
      r.latest = undefined;
      yield* TestClock.adjust("2 hours");
      yield* looks;
      const silent = yield* call(buildVersion, { build: idOf(V1, "1") });
      publish(r, "160.0.1.1", "3".repeat(64), true);
      r.latest = "160.0.1.1";
      yield* TestClock.adjust("2 hours");
      yield* looks;
      const unsigned = yield* call(buildVersion, { build: idOf(V1, "1") });
      return { known, silent, unsigned };
    })
  );
  assert.equal(result.known.newer?.version, V2);
  assert.deepEqual(result.silent, result.known);
  assert.deepEqual(result.unsigned, result.known);
});

test("the look asks CloakHQ for no platform the browser never started on, and a launch still takes the newest", async () => {
  const r = world();
  const { result } = await run(
    { releases: r },
    Effect.gen(function* playing() {
      yield* looks;
      const before = [...r.asked];
      yield* starts;
      r.latest = V2;
      yield* TestClock.adjust("2 hours");
      yield* looks;
      return { before, started: yield* starts };
    })
  );
  assert.deepEqual(result.before, []);
  assert.ok(!r.asked.includes("latest:linux-arm64"));
  assert.ok("build" in result.started);
  assert.equal(result.started.build.id, idOf(V2, "2"));
});

test("a build of another make has no version, and one is told without the worker's records", async () => {
  const { result } = await run(
    { releases: world(), stateDown: true },
    Effect.all({
      other: call(buildVersion, { build: "chrome-159.0.8154.58" }),
      own: call(buildVersion, { build: idOf(V1, "1") }),
    })
  );
  assert.deepEqual(result.other, {});
  assert.deepEqual(result.own, { version: V1 });
});
