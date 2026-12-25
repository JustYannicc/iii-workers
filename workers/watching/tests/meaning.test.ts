// How a play began and whether it was meant: what services say, what the person says over it, and
// a table from before there was either; and whether a service has what it was told to change.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { call, implement, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { test } from "vitest";

import {
  correct,
  importArchive,
  listHistory,
  NotPossible,
  providerContracts,
  record,
  ServiceFailed,
  setProgress,
  setWatched,
  versionLive,
} from "../src/contracts.ts";
import type { Item, Play, Progress } from "../src/contracts.ts";
import { migrate } from "../src/store.ts";
import { untilSettled, withWatching } from "../src/testing.ts";

const thing = (id: string, kind: Item["kind"] = "video"): Item => ({
  id,
  kind,
  plays_in: "somewhere",
  service: "demo",
  title: `Title ${id}`,
  url: `https://example.com/${id}`,
});
const play = (id: string, more: Partial<Play> = {}): Play => ({
  at: "2026-12-11T20:00:00Z",
  item: thing(id),
  key: `k:${id}`,
  ...more,
});

const answer = async <A, E>(
  { run }: ReturnType<typeof withWatching>,
  effect: Effect.Effect<A, E, IIIWorker>
) => {
  const result = await run(effect);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};

const ids = (intent: "deliberate" | "incidental" | "unknown") =>
  Effect.map(call(listHistory, { intent }), ({ events }) =>
    events.map(({ item }) => item.id)
  );

test("what a report says of a play stays a guess, and what the person says stands over it", async () => {
  const layer = withWatching();
  const seen = await answer(
    layer,
    Effect.gen(function* meaning() {
      const later = "2026-12-11T20:10:00Z";
      const first = yield* call(record, play("a"));
      const known = yield* call(
        record,
        play("a", { began: "autoplay", intent: "incidental" })
      );
      const other = yield* call(
        record,
        play("a", { at: later, began: "picked", intent: "deliberate" })
      );
      yield* call(correct, {
        began: null,
        id: first.event.id,
        intent: "incidental",
      });
      const after = yield* call(
        record,
        play("a", {
          at: "2026-12-11T20:20:00Z",
          began: "picked",
          intent: "deliberate",
        })
      );
      const { event } = yield* call(record, play("b"));
      // Nobody can tell of this one: an answer too, so it is not asked about again.
      const mute = yield* call(record, play("d"));
      const said = yield* call(correct, { id: mute.event.id, intent: null });
      // A guess from an earlier moment counts while there is none.
      yield* call(record, play("e", { at: later }));
      yield* call(record, play("e", { intent: "deliberate" }));
      yield* call(record, play("c", { intent: "deliberate" }));
      return {
        after: after.event,
        b: event.corrected_fields,
        said: said.corrected_fields,
        deliberate: yield* ids("deliberate"),
        first: first.event,
        incidental: yield* ids("incidental"),
        known,
        other: other.event,
        unknown: yield* ids("unknown"),
      };
    })
  );
  assert.deepEqual(
    [seen.first.began, seen.first.intent],
    [undefined, undefined]
  );
  // A guess that comes later is no news to observers.
  assert.equal(seen.known.change, "unchanged");
  assert.deepEqual(
    [seen.known.event.began, seen.known.event.intent],
    ["autoplay", "incidental"]
  );
  assert.deepEqual(
    [seen.other.began, seen.other.intent],
    ["autoplay", "deliberate"]
  );
  assert.deepEqual(
    [seen.after.began, seen.after.intent, seen.after.corrected],
    [undefined, "incidental", true]
  );
  assert.deepEqual(
    [seen.deliberate, seen.incidental, seen.unknown],
    [["e", "c"], ["a"], ["b"]]
  );
  assert.deepEqual([seen.b, seen.said], [undefined, ["intent"]]);
});

test("an audiobook and an article are kept as what they are, and an archive's play keeps its meaning", async () => {
  const seen = await answer(
    withWatching(),
    Effect.gen(function* keeping() {
      yield* call(record, play("book", { item: thing("book", "audiobook") }));
      yield* call(record, play("text", { item: thing("text", "article") }));
      const plays = [
        { ...play("old", { began: "picked", intent: "deliberate" }), key: "o" },
      ];
      yield* call(importArchive, { archive: "old", plays });
      const again = yield* call(importArchive, { archive: "old", plays });
      const { events } = yield* call(listHistory, {});
      return { again, events };
    })
  );
  assert.equal(seen.again.plays.already, 1);
  assert.deepEqual(
    seen.events
      .map(({ began, intent, item }) => [item.kind, began, intent])
      .toSorted(([a = ""], [b = ""]) => a.localeCompare(b)),
    [
      ["article", undefined, undefined],
      ["audiobook", undefined, undefined],
      ["video", "picked", "deliberate"],
    ]
  );
});

test("a history from before these columns gets them, and keeps its plays", async () => {
  const database = databaseInMemory();
  const live = sqlClient({}).pipe(
    Layer.provideMerge(database.layer),
    Layer.provideMerge(testLayer({ name: "watching" }))
  );
  const columns = await Effect.runPromise(
    Effect.gen(function* upgrading() {
      const sql = yield* SqlClient.SqlClient;
      yield* migrate;
      yield* sql`ALTER TABLE watching_plays DROP COLUMN intent`;
      yield* migrate;
      yield* sql`ALTER TABLE watching_plays DROP COLUMN began`;
      yield* sql`ALTER TABLE watching_plays DROP COLUMN intent`;
      yield* sql`INSERT INTO watching_plays ${sql.insert({
        at: "2026-12-11T20:00:00Z",
        at_ms: 1,
        finished: 1,
        id: "p",
        item: JSON.stringify(thing("a")),
        item_id: "a",
        reported_item_id: "a",
        service: "demo",
        source: "live",
        started_at: "2026-12-11T20:00:00Z",
        started_ms: 1,
      })}`;
      yield* migrate;
      yield* migrate;
      return yield* sql`SELECT id, began, intent FROM watching_plays`;
    }).pipe(Effect.provide(live))
  );
  assert.deepEqual(columns, [{ began: null, id: "p", intent: null }]);
});

const demo = providerContracts("demo");
/** A service that keeps a position its own way, and answers `stale` before it has caught up. */
const keeping = (
  keep: (asked: number) => number,
  { duration = 6000, stale = 0 }: { duration?: number; stale?: number } = {}
) => {
  let at: Progress | undefined;
  let looks = 0;
  return [
    versionLive("demo"),
    implement(demo.setProgress, ({ item_id, position_seconds }) =>
      Effect.sync(() => {
        const position = keep(position_seconds);
        at = {
          duration_seconds: duration,
          finished: position === 0 && position_seconds > 0,
          item_id,
          position_seconds: position,
          service: "demo",
        };
        return {};
      })
    ),
    implement(demo.setWatched, ({ item_id, watched }) =>
      Effect.sync(() => {
        at = {
          finished: watched,
          item_id,
          position_seconds: 0,
          service: "demo",
        };
        return {};
      })
    ),
    implement(demo.progress, () =>
      Effect.sync(() => {
        looks += 1;
        return {
          account: "home",
          progress: at === undefined || looks <= stale ? [] : [at],
        };
      })
    ),
  ];
};
const tell = (position_seconds: number) =>
  call(setProgress, { item_id: "a", position_seconds, service: "demo" });

test("a change is read back from the service, which may round it, take a moment or call the end watched", async () => {
  const holds = async (
    providers: ReturnType<typeof keeping>,
    position: number
  ) => {
    const { runOnTestClock } = withWatching(providers);
    const result = await runOnTestClock(untilSettled(tell(position)));
    assert.ok(result._tag === "Success", JSON.stringify(result));
    return result.success.check;
  };
  const exact = await holds(
    keeping((asked) => asked - 10),
    1000
  );
  assert.deepEqual(
    [exact.holds, exact.progress?.position_seconds, exact.progress?.account],
    ["yes", 990, "home"]
  );
  const late = await holds(
    keeping((asked) => asked, { stale: 1 }),
    1000
  );
  assert.equal(late.holds, "yes");
  const ended = await holds(
    keeping(() => 0),
    5900
  );
  assert.equal(ended.holds, "yes");
  const ignored = await holds(
    keeping(() => 0),
    1000
  );
  assert.deepEqual(
    [ignored.holds, ignored.progress?.position_seconds],
    ["no", 0]
  );
  const forgotten = await holds(
    keeping((asked) => asked, { stale: 9 }),
    1000
  );
  assert.deepEqual(forgotten, { holds: "no" });
});

const watched = (value: boolean) =>
  call(setWatched, { item_id: "a", service: "demo", watched: value });

const looking = async (progress: ReturnType<typeof keeping>[number]) => {
  const layer = withWatching([
    ...keeping((asked) => asked).slice(0, 3),
    progress,
  ]);
  const result = await layer.runOnTestClock(
    untilSettled(
      call(setProgress, {
        account: "parents",
        item_id: "a",
        position_seconds: 12,
        service: "demo",
      })
    )
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return { check: result.success.check, events: layer.events };
};

test("a slow or failing look never turns the change into a failure, and keeps what was said", async () => {
  const stays = {
    finished: false,
    item_id: "a",
    position_seconds: 0,
    service: "demo",
  };
  const slow = await looking(
    implement(demo.progress, ({ account = "home" }) =>
      Effect.delay(Effect.succeed({ account, progress: [stays] }), "2 seconds")
    )
  );
  assert.deepEqual(slow.check, {
    holds: "no",
    progress: { ...stays, account: "parents" },
  });
  assert.ok(
    slow.events.some((event) =>
      JSON.stringify(event).includes(
        '"function":"demo::watching::progress::set","service":"demo","holds":"no"'
      )
    ),
    JSON.stringify(slow.events)
  );
  const never = await looking(
    implement(demo.progress, () =>
      Effect.delay(
        Effect.succeed({ account: "home", progress: [stays] }),
        "10 seconds"
      )
    )
  );
  assert.equal(never.check.holds, "unknown");
  assert.match(never.check.why ?? "", /did not say in time/u);
  const broken = await looking(
    implement(demo.progress, () =>
      Effect.fail(
        new ServiceFailed({
          code: "unavailable",
          reason: "down for a moment",
          service: "demo",
        })
      )
    )
  );
  assert.equal(broken.check.holds, "unknown");
  assert.match(broken.check.why ?? "", /down for a moment/u);
});

test("a service that cannot say where the person stands leaves it unknown, with why", async () => {
  const seen = await answer(
    withWatching(keeping((asked) => asked)),
    Effect.all([watched(true), watched(false)])
  );
  assert.deepEqual(
    seen.map(({ check }) => check.holds),
    ["yes", "yes"]
  );
  const mute = [
    ...keeping((asked) => asked).slice(0, 3),
    implement(demo.progress, () =>
      Effect.fail(
        new NotPossible({
          capability: "saying where you are",
          reason: "it keeps that to itself",
          service: "demo",
        })
      )
    ),
  ];
  const { check } = await answer(withWatching(mute), watched(true));
  assert.equal(check.holds, "unknown");
  assert.match(check.why ?? "", /keeps that to itself/u);
});
