// What pages with a list are told of a service that stops answering, and how long a list waits. The clock is
// the test's.
import assert from "node:assert/strict";

import { Effect, Layer, ManagedRuntime, Schema } from "effect";
import { TestClock } from "effect/testing";
import { defineFunction, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { ItemsChanged } from "../src/change.ts";
import { ItemsFailed } from "../src/format.ts";
import {
  deskOf,
  dueOf,
  lookedAt,
  owes,
  owing,
  tellingAccounts,
  tellStanding,
} from "../src/index.ts";
import type { Looked } from "../src/index.ts";

const HOST = "example.com";
const changed = defineFunction({
  description: "Items changed.",
  id: "things::items::on-change",
  input: ItemsChanged,
  output: ItemsChanged,
  private: true,
});
const eventIn = Schema.decodeUnknownSync(ItemsChanged);

const world = () => {
  const places: (readonly string[])[] = [];
  const runtime = ManagedRuntime.make(
    serve(implement(changed, Effect.succeed)).pipe(
      Layer.provideMerge(
        testLayer({
          intercept: ({ functionId, payload }, proceed) =>
            Effect.tap(proceed, () =>
              Effect.sync(() => {
                if (functionId === changed.id) {
                  places.push(
                    eventIn(payload).places.map(({ scope }) => scope)
                  );
                }
              })
            ),
        })
      ),
      Layer.provideMerge(
        Layer.effectDiscard(TestClock.setTime(1_800_000_000_000)).pipe(
          Layer.provideMerge(TestClock.layer())
        )
      )
    )
  );
  onTestFinished(async () => {
    await runtime.dispose();
  });
  return {
    run: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      await runtime.runPromise(effect),
    told: () => places.splice(0),
  };
};

const NONE = new Set<string>();
const HOME = new Set(["home"]);
const placesOf = (scope: string) => [{ host: HOST, scope }];
const seen = (key: string): Looked => ({
  answered: HOME,
  failed: NONE,
  key,
  places: placesOf(key),
  there: ["home"],
});
const missed = (key: string): Looked => ({
  ...seen(key),
  answered: NONE,
  failed: HOME,
});
const LISTS = ["shop", "till"].map((scope) => ({
  places: placesOf(scope),
  sources: ["home"],
}));

test("a service that stops for several lists is told once for all of them, and so is that it is back", async () => {
  const { run, told } = world();
  const round = async (...looks: readonly Looked[]) => {
    await run(
      tellStanding(changed, HOST, looks, { given: HOME, lists: LISTS })
    );
    return told();
  };
  assert.deepEqual(await round(seen("shop"), seen("till")), []);
  assert.deepEqual(await round(missed("shop"), missed("till")), [
    ["shop", "till"],
  ]);
  assert.deepEqual(await round(missed("shop"), missed("till")), []);
  assert.deepEqual(await round(seen("shop"), seen("till")), [["shop", "till"]]);
  // One of them alone does not ring for the other one, round after round.
  assert.deepEqual(await round(seen("shop"), missed("till")), [["till"]]);
  await run(owes({ source: "home" }));
  assert.deepEqual(await round(seen("shop"), missed("till")), []);
  assert.deepEqual(await round(seen("shop"), seen("till")), [["till", "shop"]]);
});

test("a list that fails again whenever it is told of is told of less and less often, until it works", async () => {
  const { run, told } = world();
  const home = { source: "home" };
  const round = async () => {
    const looks = [seen("shop")];
    await run(
      tellStanding(changed, HOST, looks, { given: HOME, lists: LISTS })
    );
    return told().length;
  };
  await run(owes(home, "a question"));
  const minutes: number[] = [];
  for (let minute = 0; minute < 45; minute += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    if ((await round()) > 0) {
      minutes.push(minute);
      // Its page reads it, and it fails.
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await run(owes(home, "a question"));
    }
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await run(TestClock.adjust("1 minute"));
  }
  assert.deepEqual(minutes, [0, 4, 12, 27, 42]);
  // Another question that works changes nothing about it.
  const works = Effect.succeed({ at: 0, value: "a list" });
  await run(owing(home, "another")(works));
  assert.equal(await round(), 0);
  // Its own does: other pages are told now, and it begins anew.
  await run(owing(home, "a question")(works));
  assert.equal(await round(), 1);
  await run(owing(home, "a question")(works));
  await run(owes(home, "a question"));
  assert.equal(await round(), 1);
});

test("whoever was given no list knows that there is none, and hears of no return either", async () => {
  const { run, told } = world();
  for (const look of [missed("shop"), seen("shop")]) {
    // oxlint-disable-next-line no-await-in-loop -- one round after the other.
    await run(
      tellStanding(changed, HOST, [look], { given: NONE, lists: LISTS })
    );
    assert.deepEqual(told(), []);
  }
});

test("accounts that can't be read, are back or are others are told once each", async () => {
  const { run, told } = world();
  const accountsAre = async (sources: readonly string[] | undefined) => {
    const read =
      sources === undefined
        ? Effect.fail("not now" as const)
        : Effect.succeed(sources);
    const telling = tellingAccounts(
      changed,
      Effect.succeed(HOME),
      (found: readonly string[]) => (found.length === 0 ? undefined : found)
    );
    await run(read.pipe(telling, Effect.result));
    return told();
  };
  assert.deepEqual(await accountsAre(["home"]), []);
  assert.deepEqual(await accountsAre(undefined), [[]]);
  assert.deepEqual(await accountsAre(undefined), []);
  assert.deepEqual(await accountsAre(["home"]), [[]]);
  // Nobody knows whether these are all.
  assert.deepEqual(await accountsAre([]), []);
  assert.deepEqual(await accountsAre(["work", "home"]), [[]]);
  assert.deepEqual(await accountsAre(["home", "work"]), []);
});

test("with more lists than fit each waits longer, but not for a limit or an outage", async () => {
  const { run } = world();
  const lists = [{ key: "shop" }, { key: "till" }];
  const dueAfter = async (seconds: number) => {
    await run(TestClock.adjust(`${seconds} seconds`));
    const { due } = await run(dueOf(lists, 1));
    return due.map(({ key }) => key);
  };
  await run(dueOf(lists, 1));
  await run(lookedAt("shop", 60_000));
  await run(lookedAt("till", 60_000, false));
  assert.deepEqual(await dueAfter(50), []);
  assert.deepEqual(await dueAfter(10), ["till"]);
  await run(lookedAt("till", 600_000, false));
  assert.deepEqual(await dueAfter(50), []);
  assert.deepEqual(await dueAfter(10), ["shop"]);
});

test("an account that nobody had to ask is told of as well, but not while it has to wait", async () => {
  const { run, told } = world();
  const look: Looked = { ...seen("shop"), there: ["home", "work"] };
  const lists = [{ places: placesOf("shop"), sources: ["home", "work"] }];
  const round = async () => {
    await run(tellStanding(changed, HOST, [look], { given: HOME, lists }));
    return told();
  };
  const work = { source: "work" };
  await run(owes(work, "a question"));
  const failure = new ItemsFailed({ code: "rate_limited", said: "Later." });
  const { low } = await run(deskOf);
  low.set("work", { failure, until: 1_800_000_060_000 });
  assert.deepEqual(await round(), []);
  await run(TestClock.adjust("1 minute"));
  assert.deepEqual(await round(), [["shop"]]);
  assert.deepEqual(await round(), []);
});
