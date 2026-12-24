// Looks beside each other: a call that is lost in the middle of a pass, two looks at one thing, and
// a name that means another thing by now.
import assert from "node:assert/strict";

import { Clock, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { stateList } from "iii-effect/state";
import { test } from "vitest";

import { realSleep } from "./support/wait.ts";
import {
  begin,
  kindsOf,
  kindsTold,
  run,
  setup,
  status,
  wait,
} from "./support/watch.ts";

const EVERY_WATCH = { "input.watch_id": { $prefix: "w" } };
const quarter = Effect.gen(function* quarterMinute() {
  yield* TestClock.adjust("15 seconds");
  yield* realSleep(60);
});

const seconds = (count: number) =>
  Effect.gen(function* waitSeconds() {
    for (let second = 0; second < count; second += 1) {
      yield* TestClock.adjust("1 second");
      yield* realSleep(1);
    }
  });

test("one list of the watches that is lost in a pass costs no look and repeats no event", async () => {
  const things = ["1", "2", "3", "4", "5", "6", "7", "8"];
  let isOn = false;
  let lists = 0;
  const at = setup({
    // The events take a while, so that others are on their way when the list is lost.
    duringRaise: () => realSleep(15),
    loses: (functionId) => {
      lists += isOn && functionId === stateList.id ? 1 : 0;
      // The tick and the pass list once each; from the third on, a look lists.
      return isOn && functionId === stateList.id && lists === 9;
    },
  });
  at.service.filter = EVERY_WATCH;
  await run(
    at,
    Effect.gen(function* body() {
      for (const n of things) {
        yield* begin(`w${n}`, 600, `c${n}`);
      }
      at.service.change({ column: "doing" });
      const { looks } = at.service;
      // The clock runs up to the pass, in which the ninth list is a look's.
      yield* TestClock.adjust("45 seconds");
      isOn = true;
      yield* quarter;
      yield* realSleep(300);
      assert.ok(lists >= 9, `${lists}`);
      assert.equal(at.service.looks, looks + things.length);
      isOn = false;
      yield* wait(2);
      const ids = at.service.told.map(({ event_id }) => event_id);
      assert.equal(ids.length, things.length);
      assert.equal(new Set(ids).size, things.length);
    })
  );
});

test("a watch that comes while its thing is read goes on from that look", async () => {
  // As GitLab's word on merging: while it checks again, what it said before still stands.
  let isSlow = false;
  const at = setup({
    duringLook: () => (isSlow ? Effect.sleep("5 seconds") : Effect.void),
    found: (now, before) =>
      now.column === "checking"
        ? { ...now, column: before?.column ?? "unknown" }
        : now,
  });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin("w1");
      at.service.change({ column: "conflict" });
      isSlow = true;
      // The pass asks at 60 s and is answered at 65 s.
      yield* seconds(62);
      at.service.change({ column: "checking" });
      isSlow = false;
      yield* Effect.all([begin("w2"), seconds(20)], {
        concurrency: "unbounded",
      });
      assert.equal(at.service.before.at(-1), "conflict");
      yield* seconds(70);
      at.service.change({ column: "conflict" });
      yield* seconds(70);
      assert.deepEqual(
        at.service.told.map(({ watch_id }) => watch_id),
        ["w1"]
      );
      assert.deepEqual(kindsTold(at), [["moved"]]);
    })
  );
});

test("a name that means another thing by now is looked up as the caller said it", async () => {
  // As a project that was deleted while another took its path: the first watch knows its number.
  let isReplaced = false;
  const at = setup({
    found: (now, before) =>
      isReplaced && before?.column === "todo"
        ? { ...before, state: "closed" }
        : now,
  });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin("w1");
      yield* wait(0.5);
      isReplaced = true;
      at.service.change({ column: "new" });
      const other = yield* begin("w2");
      assert.deepEqual(
        [other.status, other.snapshot.column],
        ["active", "new"]
      );
      yield* wait(3);
      const now = yield* status("w2");
      assert.deepEqual([now.status, now.snapshot.column], ["active", "new"]);
      assert.ok(at.service.told.every(({ watch_id }) => watch_id !== "w2"));
    })
  );
});

test("a watch that waited too long for its answer fails, and the next one still names what is untold", async () => {
  // w1 has ended with an item untold; w2 follows the same thing, and the service takes 18 s.
  let isSlow = false;
  let leaves = false;
  const at: ReturnType<typeof setup> = setup({
    duringLook: () =>
      Effect.suspend(() => {
        if (leaves) {
          leaves = false;
          at.service.observed = false;
        }
        return isSlow ? Effect.sleep("18 seconds") : Effect.void;
      }),
    limits: { unobservedMs: 5 * 60_000 },
  });
  await run(
    at,
    Effect.gen(function* body() {
      yield* begin("w1");
      leaves = true;
      at.service.change({ column: "doing" });
      yield* wait(8);
      const { stopped_because, untold } = yield* status("w1");
      assert.equal(stopped_because, "no_observer");
      assert.deepEqual(kindsOf(untold), ["moved"]);
      at.service.observed = true;
      yield* begin("w2");
      isSlow = true;
      const { looks } = at.service;
      while (at.service.looks === looks) {
        yield* seconds(1);
      }
      const asked = yield* Clock.currentTimeMillis;
      const answer = yield* Effect.forkChild(
        Effect.gen(function* askSlowly() {
          const failure = yield* Effect.flip(begin("w1"));
          return { failure, took: (yield* Clock.currentTimeMillis) - asked };
        })
      );
      yield* seconds(40);
      const { failure, took } = yield* Fiber.join(answer);
      assert.equal(failure._tag, "WatchUnreadable");
      assert.ok(took > 25_000, `it waited for the other look: ${took} ms`);
      isSlow = false;
      yield* seconds(20);
      assert.deepEqual((yield* status("w1")).untold, untold, "nothing written");
      assert.deepEqual((yield* begin("w1")).untold, untold);
    })
  );
});

test("a slow service can be watched: with nothing untold, a late answer loses nothing", async () => {
  const at = setup({ duringLook: () => Effect.sleep("26 seconds") });
  await run(
    at,
    Effect.gen(function* body() {
      const answer = yield* Effect.forkChild(begin("w1"));
      yield* seconds(30);
      const { status: started, untold } = yield* Fiber.join(answer);
      assert.equal(started, "active");
      assert.deepEqual(untold, []);
      assert.equal((yield* status("w1")).status, "active");
    })
  );
});
