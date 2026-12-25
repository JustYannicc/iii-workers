/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// changes() for a worker with several accounts and several events: a record per key, one key's
// failure holding no other, each change raised on the event its route names, the poll's own codes.
import assert from "node:assert/strict";

import { Clock, Deferred, Effect, Fiber, Layer, Schema } from "effect";
import type { Duration } from "effect";
import { TestClock } from "effect/testing";
import { call, defineFunction, memoryState } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateGet } from "iii-effect/state";
import { test } from "vitest";

import { changes, PollFailed, refusedPoll } from "../src/changes.ts";
import { advanceUntil, testWorker } from "./support/test-worker.ts";

const Video = Schema.Struct({
  event_id: Schema.String,
  kind: Schema.Literals(["upload", "live"]),
});
type Video = typeof Video.Type;

const Cursor = Schema.Struct({ cursor: Schema.String });

const onUpload = defineFunction({
  description: "Called once per upload.",
  id: "stand-in::on-upload",
  input: Video,
  output: Video,
  private: true,
});
const onLive = defineFunction({
  description: "Called once per live stream.",
  id: "stand-in::on-live",
  input: Video,
  output: Video,
  private: true,
});

// Each account's videos, in order; a cursor is how many were read.
const accounts = () => {
  const videos = new Map<string, Video[]>([
    ["home", []],
    ["work", []],
  ]);
  const refusing = new Set<string>();
  // How long a refusal asks to wait, in seconds, per account, as connect's ServiceRefused carries it.
  const asks = new Map<string, number>();
  const asked: string[] = [];
  // When each was asked, by the test's clock, in milliseconds.
  const askedAt: { readonly account: string; readonly at: number }[] = [];
  // The accounts whose answer waits for the test, by what lets it go.
  const held = new Map<string, Deferred.Deferred<boolean>>();
  // The accounts that say each time that there is more to read.
  const readingOn = new Set<string>();
  return {
    add: (account: string, kind: Video["kind"]) => {
      const list = videos.get(account) ?? [];
      list.push({ event_id: `${account}/${kind}/${list.length}`, kind });
      videos.set(account, list);
    },
    asked,
    askedAt,
    asks,
    held,
    poll: (cursor: string | undefined, account: string) =>
      Effect.gen(function* answer() {
        asked.push(account);
        askedAt.push({ account, at: yield* Clock.currentTimeMillis });
        const letGo = held.get(account);
        if (letGo !== undefined) {
          yield* Deferred.await(letGo);
        }
        if (refusing.has(account)) {
          return yield* Effect.fail(
            refusedPoll({
              message: `${account} is signed out`,
              retry_after: asks.get(account),
            })
          );
        }
        const list = videos.get(account) ?? [];
        const from = cursor === undefined ? list.length : Number(cursor);
        return {
          changes: list.slice(from),
          cursor: String(list.length),
          more: readingOn.has(account),
          said: from > 0 && from === list.length ? [] : ["beyond_newest"],
        };
      }),
    readingOn,
    refusing,
  };
};

/** Lets `duration` pass while nobody observes, so the clock's own polls stay out of the count. */
const passUnobserved = (observed: Set<string>, duration: Duration.Input) =>
  Effect.gen(function* pass() {
    const were = [...observed];
    observed.clear();
    yield* TestClock.adjust(duration);
    for (const id of were) {
      observed.add(id);
    }
  });

const setup = (observed: Set<string>) => {
  const service = accounts();
  const state = memoryState();
  // The accounts there are; a test adds one that is connected later.
  const keys = ["work", "home"];
  const raised: { readonly event: string; readonly id: string }[] = [];
  let polls = 0;
  const { layer, reset, spec } = changes({
    also: [onLive],
    event: onUpload,
    every: Effect.succeed("30 seconds"),
    keys: Effect.sync(() => [...keys]),
    poll: service.poll,
    route: (video) => (video.kind === "live" ? onLive : onUpload),
  });
  const worker = testWorker({
    intercept: (made, proceed) => {
      polls += made.functionId === spec.id ? 1 : 0;
      return made.functionId === onUpload.id || made.functionId === onLive.id
        ? Effect.tap(proceed, () =>
            Effect.sync(() => {
              raised.push({
                event: made.functionId,
                id: Schema.decodeUnknownSync(Video)(made.payload).event_id,
              });
            })
          )
        : proceed;
    },
    observed: (id) => observed.has(id),
    state,
  });
  const run = async <A, E>(program: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(
      program.pipe(
        Effect.provide(
          layer.pipe(
            Layer.provideMerge(worker),
            Layer.provideMerge(TestClock.layer())
          )
        )
      )
    );
  return { keys, polls: () => polls, raised, reset, run, service, spec };
};

test("each key keeps its own record, and one key failing holds no other", async () => {
  const { raised, run, service, spec } = setup(new Set([onUpload.id]));
  const result = await run(
    Effect.gen(function* keyed() {
      yield* call(spec, {});
      service.add("work", "upload");
      service.add("home", "upload");
      service.refusing.add("home");
      const second = yield* call(spec, {});
      const records = {
        home: yield* call(stateGet, {
          key: `${onUpload.id}/home`,
          scope: "changes",
        }),
        work: yield* call(stateGet, {
          key: `${onUpload.id}/work`,
          scope: "changes",
        }),
      };
      service.refusing.delete("home");
      const third = yield* call(spec, {});
      return { records, second, third };
    })
  );
  assert.deepEqual(
    result.second.looks?.map(({ emitted, failed, key }) => ({
      emitted,
      failed,
      key,
    })),
    [
      { emitted: 1, failed: undefined, key: "work" },
      { emitted: 0, failed: "home is signed out", key: "home" },
    ]
  );
  // Home's record stayed where it was; work's moved on.
  assert.deepEqual(
    {
      home: Schema.decodeUnknownSync(Cursor)(result.records.home).cursor,
      work: Schema.decodeUnknownSync(Cursor)(result.records.work).cursor,
    },
    { home: "0", work: "1" }
  );
  assert.equal(result.third.emitted, 1);
  assert.deepEqual(
    raised.map(({ id }) => id),
    ["work/upload/0", "home/upload/0"]
  );
  assert.deepEqual(service.asked, [
    "work",
    "home",
    "work",
    "home",
    "work",
    "home",
  ]);
});

test("a refused key waits by itself, as long as the service asked and longer each time", async () => {
  const observed = new Set([onUpload.id]);
  const { run, service, spec } = setup(observed);
  const homeAsked = () => service.asked.filter((key) => key === "home").length;
  const counts = await run(
    Effect.gen(function* waiting() {
      yield* call(spec, { due_only: true });
      service.refusing.add("home");
      service.asks.set("home", 300);
      yield* call(spec, { due_only: true });
      const refused = homeAsked();
      yield* passUnobserved(observed, "4 minutes");
      const waited = yield* call(spec, { due_only: true });
      const during = homeAsked();
      yield* passUnobserved(observed, "1 minute");
      // Asked again after its five minutes, and refused without a wait of the service's: the
      // second refusal in a row waits four ticks of 30 seconds.
      service.asks.clear();
      yield* call(spec, { due_only: true });
      const again = homeAsked();
      yield* passUnobserved(observed, "1 minute");
      yield* call(spec, { due_only: true });
      const doubled = homeAsked();
      yield* passUnobserved(observed, "1 minute");
      service.refusing.delete("home");
      yield* call(spec, { due_only: true });
      const back = homeAsked();
      // Answered: no wait is left.
      yield* call(spec, { due_only: true });
      return {
        after: homeAsked(),
        again,
        back,
        doubled,
        during,
        refused,
        waited,
      };
    })
  );
  const { waited, ...asked } = counts;
  assert.deepEqual(asked, {
    after: 5,
    again: 3,
    back: 4,
    doubled: 3,
    during: 2,
    refused: 2,
  });
  assert.deepEqual(
    waited.looks?.map(({ key, skipped }) => ({ key, skipped })),
    [
      { key: "work", skipped: undefined },
      { key: "home", skipped: "waiting after a refusal" },
    ]
  );
  assert.equal(service.asked.filter((key) => key === "work").length, 7);
});

test("a poll made by hand asks a refused key now", async () => {
  const { run, service, spec } = setup(new Set([onUpload.id]));
  const byHand = await run(
    Effect.gen(function* asking() {
      yield* call(spec, {});
      service.add("home", "upload");
      service.refusing.add("home");
      service.asks.set("home", 300);
      yield* call(spec, {});
      service.refusing.delete("home");
      return yield* call(spec, {});
    })
  );
  assert.equal(byHand.emitted, 1);
});

test("the worker's own clock leaves a refused key alone and goes on with the others", async () => {
  const { run, service } = setup(new Set([onUpload.id]));
  const asked = (key: string) =>
    service.asked.filter((each) => each === key).length;
  const until = (looks: number) =>
    advanceUntil(`${looks} looks`, () => asked("work") >= looks, "1 second");
  const home = await run(
    Effect.gen(function* ticking() {
      yield* until(1);
      service.refusing.add("home");
      service.asks.set("home", 300);
      // One look every 30 seconds: the refusal at 40 seconds holds until 340.
      yield* until(9);
      const held = asked("home");
      yield* until(14);
      return { held, later: asked("home") };
    })
  );
  assert.deepEqual(home, { held: 2, later: 3 });
});

test("a key with more to read is read on by itself, and the others keep their own time", async () => {
  const { run, service, spec } = setup(new Set([onUpload.id]));
  const asked = (key: string) =>
    service.asked.filter((each) => each === key).length;
  const counts = await run(
    Effect.gen(function* readingOn() {
      yield* advanceUntil("a first look", () => asked("home") >= 1, "1 second");
      service.readingOn.add("work");
      const from = asked("home");
      const began = asked("work");
      yield* advanceUntil(
        "a hundred pages",
        () => asked("work") >= began + 100,
        "1 second"
      );
      const meanwhile = asked("home") - from;
      // By hand every key is asked, whoever's turn it is.
      yield* call(spec, {});
      const byHand = asked("home") - from - meanwhile;
      service.readingOn.clear();
      const start = yield* Clock.currentTimeMillis;
      const before = asked("home");
      yield* advanceUntil(
        "the next look at home",
        () => asked("home") > before,
        "1 second"
      );
      const waited = (yield* Clock.currentTimeMillis) - start;
      const work = asked("work");
      yield* advanceUntil(
        "three more at home",
        () => asked("home") >= before + 4,
        "1 second"
      );
      return { byHand, meanwhile, waited, work: asked("work") - work };
    })
  );
  // A hundred seconds, one look every thirty.
  assert.ok(
    counts.meanwhile >= 3 && counts.meanwhile <= 4,
    `${counts.meanwhile}`
  );
  assert.equal(counts.byHand, 1);
  assert.ok(counts.waited <= 32_000, `${counts.waited} ms`);
  // Back to one look at a time for both.
  assert.ok(counts.work <= 4, `${counts.work}`);
});

/** The time between each two looks at an account, in seconds. */
const gapsOf = (
  { askedAt }: ReturnType<typeof accounts>,
  account: string
): readonly number[] => {
  const times = askedAt.filter((each) => each.account === account);
  return times
    .slice(1)
    .map(({ at }, index) => (at - (times[index]?.at ?? 0)) / 1000);
};

test("a key whose reading on ends leaves the others' next look where it was", async () => {
  const { run, service } = setup(new Set([onUpload.id]));
  const looks = (key: string) =>
    service.asked.filter((each) => each === key).length;
  await run(
    Effect.gen(function* stopsBetween() {
      service.readingOn.add("work");
      yield* advanceUntil("two looks", () => looks("home") >= 2, "1 second");
      const from = looks("work");
      yield* advanceUntil(
        "half of home's wait",
        () => looks("work") >= from + 15,
        "1 second"
      );
      service.readingOn.clear();
      yield* advanceUntil("a third look", () => looks("home") >= 3, "1 second");
    })
  );
  const [, third = 0] = gapsOf(service, "home");
  assert.ok(third >= 30 && third <= 33, `${third} seconds`);
});

test("the end of one key's wait does not have the others asked early", async () => {
  const { run, service } = setup(new Set([onUpload.id]));
  service.refusing.add("home");
  service.asks.set("home", 67);
  await run(
    advanceUntil(
      "twenty looks",
      () => service.asked.filter((key) => key === "work").length >= 20,
      "1 second"
    )
  );
  const gaps = gapsOf(service, "work");
  assert.ok(Math.min(...gaps) >= 30, gaps.join(" "));
  assert.ok(service.asked.filter((key) => key === "home").length >= 4);
});

test("a long poll by hand has the clock tick no more often", async () => {
  const { polls, run, service, spec } = setup(new Set([onUpload.id]));
  const ticks = await run(
    Effect.gen(function* byHand() {
      yield* advanceUntil(
        "a first look",
        () => service.asked.length >= 2,
        "1 second"
      );
      const letGo = yield* Deferred.make<boolean>();
      service.held.set("work", letGo);
      const hand = yield* Effect.forkChild(call(spec, {}));
      const from = polls();
      for (let second = 0; second < 120; second += 1) {
        yield* TestClock.adjust("1 second");
        yield* Effect.yieldNow;
      }
      const meanwhile = polls() - from;
      yield* Deferred.succeed(letGo, true);
      yield* Fiber.join(hand);
      return meanwhile;
    })
  );
  // The one by hand among them.
  assert.ok(ticks >= 3 && ticks <= 6, `${ticks} polls in two minutes`);
});

test("a key that is reset, or back, while another reads on is looked at at once", async () => {
  const { keys, reset, run, service } = setup(new Set([onUpload.id]));
  const looks = (key: string) =>
    service.asked.filter((each) => each === key).length;
  /** How long until work's next look, in seconds. */
  const untilWork = Effect.gen(function* next() {
    const from = yield* Clock.currentTimeMillis;
    const before = looks("work");
    yield* advanceUntil(
      "work's next look",
      () => looks("work") > before,
      "1 second"
    );
    return ((yield* Clock.currentTimeMillis) - from) / 1000;
  });
  const waited = await run(
    Effect.gen(function* afresh() {
      service.readingOn.add("home");
      const letGo = yield* Deferred.make<boolean>();
      service.held.set("home", letGo);
      // Work was looked at, and home's look in the same tick goes on.
      for (let second = 0; looks("home") < 1 && second < 60; second += 1) {
        yield* TestClock.adjust("1 second");
        yield* Effect.yieldNow;
      }
      yield* call(reset, { key: "work" });
      service.held.clear();
      yield* Deferred.succeed(letGo, true);
      const afterReset = yield* untilWork;
      // The reset is over with that look: the next comes in work's own time.
      const itsOwnTime = yield* untilWork;
      // Again, between two ticks.
      yield* call(reset, { key: "work" });
      const between = yield* untilWork;
      keys.splice(keys.indexOf("work"), 1);
      const from = looks("home");
      yield* advanceUntil(
        "without it",
        () => looks("home") >= from + 3,
        "1 second"
      );
      keys.push("work");
      return { afterReset, back: yield* untilWork, between, itsOwnTime };
    })
  );
  assert.ok(waited.afterReset <= 3, `${waited.afterReset} seconds`);
  assert.ok(waited.itsOwnTime >= 28, `${waited.itsOwnTime} seconds`);
  assert.ok(waited.between <= 3, `${waited.between} seconds`);
  assert.ok(waited.back <= 3, `${waited.back} seconds`);
});

test("a key told to wait for years is asked again after a day", async () => {
  const { run, service } = setup(new Set([onUpload.id]));
  service.refusing.add("work");
  service.asks.set("work", 90_000_000);
  await run(
    advanceUntil(
      "a second look at work",
      () => service.asked.filter((key) => key === "work").length >= 2,
      "10 minutes"
    )
  );
  const [waited = 0] = gapsOf(service, "work");
  assert.ok(waited >= 86_400 && waited <= 87_600, `${waited} seconds`);
});

test("a wait that ends while another key is looked at does not have the others asked early", async () => {
  const { run, service } = setup(new Set([onUpload.id]));
  const looks = (key: string) =>
    service.asked.filter((each) => each === key).length;
  // Refused once, work waits a minute.
  service.refusing.add("work");
  await run(
    Effect.gen(function* slowTick() {
      yield* advanceUntil("a first look", () => looks("home") >= 1, "1 second");
      // The second tick leaves work out and is held at home until work's wait is over.
      const letGo = yield* Deferred.make<boolean>();
      service.held.set("home", letGo);
      yield* advanceUntil("home's look", () => looks("home") >= 2, "1 second");
      yield* TestClock.adjust("40 seconds");
      service.held.clear();
      yield* Deferred.succeed(letGo, true);
      yield* advanceUntil("a third look", () => looks("home") >= 3, "1 second");
    })
  );
  const [, third = 0] = gapsOf(service, "home");
  // Forty seconds held, then a whole wait.
  assert.ok(third >= 69, `${third} seconds`);
});

for (const [name, input] of [
  ["a poll by hand", {}],
  ["a poll by hand that asks as the clock does", { due_only: true }],
] as const) {
  test(`a key that is reset during ${name} is looked at once that poll is over`, async () => {
    const { polls, reset, run, service, spec } = setup(new Set([onUpload.id]));
    const waited = await run(
      Effect.gen(function* duringByHand() {
        yield* advanceUntil(
          "a first look",
          () => service.asked.length >= 2,
          "1 second"
        );
        const letGo = yield* Deferred.make<boolean>();
        service.held.set("home", letGo);
        const hand = yield* Effect.forkChild(call(spec, input));
        yield* advanceUntil(
          "that poll at home",
          () => service.asked.length >= 4,
          "1 second"
        );
        const ticks = polls();
        yield* call(reset, { key: "work" });
        yield* advanceUntil(
          "a tick that finds it polling",
          () => polls() > ticks,
          "1 second"
        );
        service.held.clear();
        yield* Deferred.succeed(letGo, true);
        yield* Fiber.join(hand);
        const from = yield* Clock.currentTimeMillis;
        yield* advanceUntil(
          "work's look",
          () => service.asked.length >= 5,
          "1 second"
        );
        return ((yield* Clock.currentTimeMillis) - from) / 1000;
      })
    );
    assert.ok(waited <= 3, `${waited} seconds`);
  });
}

test("a failed poll by hand does not shorten the wait, and a reset ends it", async () => {
  const observed = new Set([onUpload.id]);
  const { reset, run, service, spec } = setup(observed);
  const home = () => service.asked.filter((key) => key === "home").length;
  const counts = await run(
    Effect.gen(function* waiting() {
      yield* call(spec, {});
      service.refusing.add("home");
      service.asks.set("home", 600);
      yield* call(spec, {});
      service.asks.clear();
      // By hand, refused without a wait of the service's.
      yield* call(spec, {});
      yield* passUnobserved(observed, "5 minutes");
      yield* call(spec, { due_only: true });
      const held = home();
      yield* call(reset, { key: "home" });
      yield* call(spec, { due_only: true });
      return { after: home(), held };
    })
  );
  assert.deepEqual(counts, { after: 4, held: 3 });
});

test("a reset has the clock look at once, though every key was told to wait an hour", async () => {
  const { reset, run, service } = setup(new Set([onUpload.id]));
  const looks = (n: number) =>
    advanceUntil(`${n} asked`, () => service.asked.length >= n, "1 second");
  const waited = await run(
    Effect.gen(function* resetting() {
      service.refusing.add("work");
      service.refusing.add("home");
      service.asks.set("work", 3600);
      service.asks.set("home", 3600);
      yield* looks(2);
      service.refusing.clear();
      yield* call(reset, { key: "home" });
      const from = yield* Clock.currentTimeMillis;
      yield* looks(3);
      return (yield* Clock.currentTimeMillis) - from;
    })
  );
  assert.ok(waited <= 5000, `looked after ${waited} ms`);
  // The one reset, and not the other, which still waits.
  assert.deepEqual(service.asked, ["work", "home", "home"]);
});

test("an account connected while every other waits is looked at within a tick", async () => {
  const { keys, run, service } = setup(new Set([onUpload.id]));
  const looked = await run(
    Effect.gen(function* connecting() {
      for (const key of ["work", "home"]) {
        service.refusing.add(key);
        service.asks.set(key, 3600);
      }
      yield* advanceUntil(
        "both asked",
        () => service.asked.length >= 2,
        "1 second"
      );
      const from = yield* Clock.currentTimeMillis;
      keys.push("new");
      yield* advanceUntil(
        "the new one asked",
        () => service.asked.includes("new"),
        "1 second"
      );
      return (yield* Clock.currentTimeMillis) - from;
    })
  );
  assert.ok(looked <= 35_000, `looked after ${looked} ms`);
  // The two others still wait.
  assert.deepEqual(service.asked, ["work", "home", "new"]);
});

test("a look that asked nothing leaves a key's wait as it was", async () => {
  const observed = new Set([onUpload.id]);
  const { run, service, spec } = setup(observed);
  const looked = await run(
    Effect.gen(function* unasked() {
      yield* call(spec, {});
      service.refusing.add("home");
      service.asks.set("home", 600);
      yield* call(spec, {});
      observed.clear();
      yield* call(spec, {});
      observed.add(onUpload.id);
      return yield* call(spec, { due_only: true });
    })
  );
  assert.equal(
    looked.looks?.find(({ key }) => key === "home")?.skipped,
    "waiting after a refusal"
  );
});

test("when every key is refused, the failure names the soonest any may be asked again", async () => {
  const { run, service, spec } = setup(new Set([onUpload.id]));
  service.refusing.add("work");
  service.refusing.add("home");
  service.asks.set("work", 900);
  service.asks.set("home", 60);
  const failure = await run(Effect.flip(call(spec, {})));
  assert.ok(failure instanceof PollFailed);
  assert.equal(failure.retry_after_ms, 60_000);
});

test("a poll fails only when every key failed", async () => {
  const { run, service, spec } = setup(new Set([onUpload.id]));
  service.refusing.add("work");
  service.refusing.add("home");
  const failure = await run(Effect.flip(call(spec, {})));
  assert.ok(failure instanceof PollFailed);
  assert.equal(failure.reason, "work is signed out; home is signed out");
});

test("each change goes out on the event its route names, polled while any of them is observed", async () => {
  // Only the live event is observed: the look still runs, and raises on both.
  const { raised, run, service, spec } = setup(new Set([onLive.id]));
  const looked = await run(
    Effect.gen(function* routed() {
      yield* call(spec, {});
      service.add("work", "upload");
      service.add("work", "live");
      return yield* call(spec, {});
    })
  );
  assert.equal(looked.emitted, 2);
  assert.deepEqual(raised, [
    { event: onUpload.id, id: "work/upload/0" },
    { event: onLive.id, id: "work/live/1" },
  ]);
});

test("the poll's own codes are said beside the helper's", async () => {
  const { run, service, spec } = setup(new Set([onUpload.id]));
  const looked = await run(
    Effect.gen(function* said() {
      yield* call(spec, {});
      service.add("work", "upload");
      return yield* call(spec, {});
    })
  );
  const work = looked.looks?.find(({ key }) => key === "work");
  assert.deepEqual(work?.said, ["beyond_newest"]);
  assert.deepEqual(work?.codes, undefined);
});
