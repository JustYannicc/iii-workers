// An archive of another tracker in the watch history: brought in once however often it is run,
// each play there once whether a service had it before or reports it later, and taken out again
// without a trace. The export is made up (ryot-export.ts).
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { batchesOf, total } from "../archives/batches.ts";
import { readRyot } from "../archives/ryot.ts";
import type { Archived } from "../archives/ryot.ts";
import {
  addToList,
  correct,
  getPlay,
  importArchive,
  listArchives,
  listHistory,
  listListItems,
  listLists,
  listRatings,
  record,
  removeArchive,
  removeFromList,
} from "../src/contracts.ts";
import type { Item, Play } from "../src/contracts.ts";
import { ownListsLive } from "../src/own-lists.ts";
import { sameThing } from "../src/same-thing.ts";
import type { withWatching } from "../src/testing.ts";
import { approvedForget, withGate } from "./approved-forget.ts";
import { exported, exportLines, seen } from "./ryot-export.ts";

const archive = "ryot";

const bring = (archived: Archived, dryRun = false) =>
  Effect.map(
    Effect.forEach(batchesOf(archived), (batch) =>
      Effect.map(
        call(importArchive, { ...batch, archive, dry_run: dryRun }),
        (counts) => ({ batch, counts })
      )
    ),
    total
  );

const history = Effect.map(
  call(listHistory, { limit: 200 }),
  ({ events }) => events
);

const answer = async <A, E>(
  { run }: ReturnType<typeof withWatching>,
  effect: Effect.Effect<A, E, IIIWorker>
) => {
  const result = await run(effect);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};

const titles = ({
  entries,
}: {
  readonly entries: readonly { readonly item: Item }[];
}) => entries.map(({ item }) => item.title);

/** The episode of the export's see_5 as Plex's account history has it. */
const plexEpisode: Item = {
  id: "5d00000000000000000000aa",
  kind: "episode",
  plays_in: "Plex",
  service: "plex",
  show: { episode: 1, season: 1, title: "Harbour Nine (2002)" },
  title: "Teil 1",
  url: "https://app.plex.tv/desktop/#!/x",
};
const plexPlay: Play = {
  at: "2026-02-01T20:02:00.000Z",
  finished: true,
  item: plexEpisode,
  key: "account-history:1",
  started_at: "2026-02-01T20:02:00.000Z",
};

test("the export is read whole: what has no place is counted, never dropped silently", () => {
  const { entries, leftOut, lists, plays, ratings } = readRyot(exported());
  assert.equal(plays.length, 7);
  assert.deepEqual(leftOut, {
    "empty list": 1,
    "entry of Ryot's own list Completed": 1,
    "play of book from openlibrary": 1,
  });
  assert.deepEqual(
    lists.map(({ kind, name }) => [kind, name]),
    [
      ["watchlist", "Watchlist"],
      ["other", "By the sea"],
    ]
  );
  assert.equal(entries.length, 3);
  assert.equal(ratings[0]?.rating, 7);
  assert.equal(ratings[0]?.item.id, "tv/13/season/1/episode/2");
  const half = plays.find(({ key }) => key === "ryot:see_4");
  assert.equal(half?.finished, false);
  assert.equal(half?.position_seconds, 1500);
  assert.equal(half?.item.plays_in, "Plex");
  assert.equal(
    plays.find(({ key }) => key === "ryot:see_7")?.item.title,
    "Episode 3"
  );
});

test("an export of several people, or a line that does not read, is refused without quoting it", () => {
  assert.throws(() => readRyot(exported([{ users: 2 }])), /one person's/u);
  assert.throws(
    () => readRyot(`{"users":1}\n{"thing":{"title":"Private"}}`),
    /^Error: Line 2 of the export does not read\.$/u
  );
});

test("ratings resume at the first unseen row and stop on an exactly full last page", async () => {
  const pages = await answer(
    withGate(),
    Effect.gen(function* paging() {
      yield* call(importArchive, {
        archive,
        ratings: [1, 2, 3, 4, 5].map((rating) => ({
          item: { ...plexEpisode, id: String(rating) },
          key: String(rating),
          rating,
        })),
      });
      const first = yield* call(listRatings, { limit: 2, offset: 1 });
      assert.equal(first.next_offset, 3);
      const last = yield* call(listRatings, {
        limit: 2,
        offset: first.next_offset,
      });
      const empty = yield* call(listRatings, { offset: 5 });
      return { empty, first, last };
    })
  );
  assert.deepEqual(
    pages.first.ratings.map(({ rating }) => rating),
    [2, 3]
  );
  assert.deepEqual(
    pages.last.ratings.map(({ rating }) => rating),
    [4, 5]
  );
  assert.equal(pages.last.next_offset, null);
  assert.deepEqual(pages.empty, { next_offset: null, ratings: [] });
});

test("a dry run counts what the import then does, and a second import changes nothing", async () => {
  const layer = withGate();
  const archived = readRyot(exported());
  const result = await answer(
    layer,
    Effect.gen(function* result() {
      const dry = yield* bring(archived, true);
      const untouched = yield* history;
      const none = yield* call(listArchives, {});
      const first = yield* bring(archived);
      const after = yield* history;
      const dryAgain = yield* bring(archived, true);
      const second = yield* bring(archived);
      const again = yield* history;
      const there = yield* call(listArchives, {});
      const { ratings } = yield* call(listRatings, {});
      return {
        after,
        again,
        dry,
        dryAgain,
        first,
        none,
        ratings,
        second,
        there,
        untouched,
      };
    })
  );
  assert.deepEqual(result.untouched, []);
  assert.deepEqual(result.none, { archives: [] });
  assert.deepEqual(result.dry, {
    entries: { added: 3, already: 0, orphaned: 0, updated: 0 },
    lists: { added: 2, already: 0, updated: 0 },
    plays: {
      added: 7,
      already: 0,
      conflicts: 0,
      matched: 0,
      repeated: 1,
      updated: 0,
    },
    ratings: { added: 1, already: 0, updated: 0 },
  });
  assert.deepEqual(result.first, result.dry);
  assert.deepEqual(result.second, {
    entries: { added: 0, already: 3, orphaned: 0, updated: 0 },
    lists: { added: 0, already: 2, updated: 0 },
    plays: {
      added: 0,
      already: 7,
      conflicts: 0,
      matched: 0,
      repeated: 0,
      updated: 0,
    },
    ratings: { added: 0, already: 1, updated: 0 },
  });
  assert.deepEqual(result.dryAgain, result.second);
  assert.equal(result.after.length, 6);
  assert.deepEqual(result.again, result.after);
  assert.deepEqual(result.there.archives, [
    { archive, entries: 3, hidden: 1, lists: 2, plays: 7, ratings: 1 },
  ]);
  assert.equal(result.ratings[0]?.rating, 7);
  // What was watched years ago is no news.
  assert.deepEqual(layer.raised, []);
});

test("a play a service already kept is there once, and taking the archive out leaves it as it was", async () => {
  const result = await answer(
    withGate(),
    Effect.gen(function* result() {
      yield* call(record, { ...plexPlay, source: "import" });
      const before = yield* history;
      const counts = yield* bring(readRyot(exported()));
      const during = yield* history;
      const count = yield* call(removeArchive, { archive, dry_run: true });
      const still = yield* history;
      const removed = yield* call(removeArchive, { archive });
      const after = yield* history;
      const { archives } = yield* call(listArchives, {});
      const { ratings } = yield* call(listRatings, {});
      const nothing = yield* call(removeArchive, { archive });
      const back = yield* bring(readRyot(exported()));
      return {
        after,
        archives,
        back,
        before,
        count,
        counts,
        during,
        nothing,
        ratings,
        removed,
        still,
      };
    })
  );
  assert.equal(result.counts.plays.matched, 1);
  assert.equal(result.during.length, 6);
  assert.equal(
    result.during.filter(({ item }) => item.show?.episode === 1).length,
    1
  );
  assert.deepEqual(result.still, result.during);
  assert.deepEqual(result.count, result.removed);
  assert.deepEqual(result.removed, {
    entries: 3,
    kept: 0,
    lists: 2,
    plays: 7,
    ratings: 1,
  });
  assert.deepEqual(result.after, result.before);
  assert.deepEqual(result.archives, []);
  assert.deepEqual(result.ratings, []);
  assert.equal(result.nothing.plays, 0);
  assert.deepEqual(result.back, result.counts);
});

test("a play a service reports after the import takes the archive's place, once", async () => {
  const result = await answer(
    withGate(),
    Effect.gen(function* result() {
      yield* bring(readRyot(exported()));
      const before = yield* history;
      const first = yield* call(record, { ...plexPlay, source: "import" });
      const second = yield* call(record, { ...plexPlay, source: "import" });
      const after = yield* history;
      const again = yield* bring(readRyot(exported()));
      yield* call(removeArchive, { archive });
      return { after, again, before, first, left: yield* history, second };
    })
  );
  assert.equal(result.first.change, "finished");
  assert.equal(result.second.change, "unchanged");
  assert.equal(result.after.length, result.before.length);
  const services = result.after
    .filter(({ item }) => item.show?.episode === 1)
    .map(({ service }) => service);
  assert.deepEqual(services, ["plex"]);
  assert.equal(result.again.plays.already, 7);
  assert.deepEqual(
    result.left.map(({ id }) => id),
    [result.first.event.id]
  );
});

test("one kept play stands for one play of the archive, never for a rewatch", async () => {
  const lines = [
    ...exportLines,
    // The same episode again, an hour and a half after see_5.
    seen("see_9", "met_c", "2026-02-01T21:30:00+00:00", {
      episode: 1,
      season: 1,
    }),
  ];
  const result = await answer(
    withGate(),
    Effect.gen(function* result() {
      yield* call(record, { ...plexPlay, source: "import" });
      const counts = yield* bring(readRyot(exported(lines)));
      return { counts, events: yield* history };
    })
  );
  assert.equal(result.counts.plays.matched, 1);
  assert.equal(
    result.events.filter(({ item }) => item.show?.episode === 1).length,
    2
  );
});

test("a play left half way months ago is not a service's play from the time between", async () => {
  const lines = exportLines.map((each) =>
    "seen" in each && each.seen.id === "see_4"
      ? seen("see_4", "met_b", null, { started: "2025-03-01T21:00:00+00:00" })
      : each
  );
  const film = { ...plexEpisode, kind: "movie", title: "Amber Tides" } as const;
  const result = await answer(
    withGate(),
    Effect.gen(function* result() {
      yield* call(record, {
        at: "2025-09-01T21:00:00Z",
        finished: true,
        item: film,
      });
      const apart = yield* bring(readRyot(exported(lines)), true);
      // At the same time they are one play, and disagree on whether it was finished.
      yield* call(record, {
        at: "2026-03-01T21:10:00Z",
        finished: true,
        item: film,
      });
      const together = yield* bring(readRyot(exported(lines)), true);
      return { apart, together };
    })
  );
  assert.equal(result.apart.plays.matched, 0);
  assert.equal(result.together.plays.matched, 1);
  assert.equal(result.together.plays.conflicts, 1);
});

test("what the person changed on the archive's plays outlives an import, a service and an undo", async () => {
  const result = await answer(
    withGate(),
    Effect.gen(function* result() {
      yield* bring(readRyot(exported()));
      const events = yield* history;
      const idOf = (key: string) =>
        events.find((event) => event.key === key)?.id ?? key;
      yield* approvedForget(idOf("ryot:see_5"));
      yield* call(correct, { id: idOf("ryot:see_1"), note: "in a cinema" });
      // The service's play of the forgotten one stays forgotten too.
      const reported = yield* call(record, { ...plexPlay, source: "import" });
      const shown = yield* history;
      const again = yield* bring(readRyot(exported()));
      const removed = yield* call(removeArchive, { archive });
      const left = yield* history;
      const kept = yield* call(getPlay, { id: idOf("ryot:see_1") });
      const all = yield* call(removeArchive, { archive, even_changed: true });
      return {
        again,
        all,
        end: yield* history,
        kept,
        left,
        removed,
        reported,
        shown,
      };
    })
  );
  assert.equal(result.reported.change, "unchanged");
  assert.ok(!result.shown.some(({ item }) => item.show?.episode === 1));
  assert.equal(result.again.plays.already, 7);
  assert.equal(result.removed.plays, 6);
  assert.equal(result.removed.kept, 1);
  assert.equal(result.left.length, 1);
  assert.equal(result.kept.note, "in a cinema");
  assert.equal(result.all.plays, 1);
  assert.deepEqual(result.end, []);
});

test("a play that went on in the archive since is updated, not doubled", async () => {
  const later = exportLines.map((each) =>
    "seen" in each && each.seen.id === "see_4"
      ? seen("see_4", "met_b", "2026-03-02T21:00:00+00:00", {
          providers: ["Plex"],
        })
      : each
  );
  const result = await answer(
    withGate(),
    Effect.gen(function* result() {
      yield* bring(readRyot(exported()));
      const counts = yield* bring(readRyot(exported(later)));
      return { counts, events: yield* history };
    })
  );
  assert.deepEqual(result.counts.plays, {
    added: 0,
    already: 6,
    conflicts: 0,
    matched: 0,
    repeated: 0,
    updated: 1,
  });
  assert.equal(result.events.length, 6);
  assert.equal(result.events[0]?.finished, true);
  assert.equal(result.events[0]?.at, "2026-03-02T21:00:00.000Z");
});

test("the archive's lists show beside the services' own, and an item taken off stays off", async () => {
  const layer = withGate([...ownListsLive]);
  const result = await answer(
    layer,
    Effect.gen(function* result() {
      yield* bring(readRyot(exported()));
      const { lists, problems } = yield* call(listLists, {});
      const watchlist = {
        list: lists.find(({ kind }) => kind === "watchlist")?.id ?? "",
        service: "watching",
      };
      const page = yield* call(listListItems, { ...watchlist, limit: 1 });
      const rest = yield* call(listListItems, {
        ...watchlist,
        cursor: page.next_cursor ?? "",
        limit: 1,
      });
      yield* call(removeFromList, { ...watchlist, item_id: "movie/12" });
      const again = yield* bring(readRyot(exported()));
      const off = yield* call(listListItems, watchlist);
      yield* call(addToList, { ...watchlist, item_id: "movie/12" });
      const on = yield* call(listListItems, watchlist);
      const unknown = yield* Effect.flip(
        call(addToList, { ...watchlist, item_id: "movie/999" })
      );
      const missing = yield* Effect.flip(
        call(listListItems, { list: "ryot:none", service: "watching" })
      );
      return { again, lists, missing, off, on, page, problems, rest, unknown };
    })
  );
  assert.deepEqual(result.problems, []);
  assert.deepEqual(
    result.lists.map(({ count, name }) => [name, count]),
    [
      ["By the sea", 1],
      ["Later", 0],
      ["Up next", 0],
      ["Watchlist", 2],
    ]
  );
  assert.deepEqual(titles(result.page), ["Amber Tides"]);
  assert.deepEqual(titles(result.rest), ["Harbour Nine"]);
  assert.equal(result.rest.next_cursor, null);
  assert.equal(result.again.entries.added, 0);
  assert.deepEqual(titles(result.off), ["Harbour Nine"]);
  assert.deepEqual(titles(result.on), ["Amber Tides", "Harbour Nine"]);
  assert.equal(result.unknown._tag, "NotOffered");
  assert.equal(result.missing._tag, "ServiceFailed");
});

test("an entry whose list was not brought in is counted and left out", async () => {
  const { entries } = readRyot(exported());
  const counts = await answer(
    withGate(),
    call(importArchive, { archive, entries })
  );
  assert.deepEqual(counts.entries, {
    added: 0,
    already: 0,
    orphaned: 3,
    updated: 0,
  });
});

const film = (service: string, title: string, ids = {}): Item => ({
  external_ids: ids,
  id: `${service}-1`,
  kind: "movie",
  plays_in: "",
  service,
  title,
  url: "",
});

test("two services' items are the same thing by a shared catalogue id, else by name", () => {
  const cases: [Item, Item, boolean][] = [
    [film("a", "Amber Tides"), film("b", "AMBER TIDES (2001)"), true],
    [film("a", "The Café & Me"), film("b", "Cafe and me"), true],
    [film("a", "Amber Tides"), film("b", "Amber Tides 2"), false],
    [film("a", "…"), film("b", "?!"), false],
    [film("a", "X", { tmdb: "1" }), film("b", "Y", { tmdb: "1" }), true],
    [film("a", "X", { tmdb: "1" }), film("b", "X", { tmdb: "2" }), false],
    [film("a", "X", { tmdb: "1" }), film("b", "X", { imdb: "tt1" }), true],
    [
      { ...film("a", "X"), kind: "show" },
      { ...film("b", "X"), kind: "show" },
      false,
    ],
    [
      plexEpisode,
      {
        ...plexEpisode,
        id: "2",
        service: "b",
        show: { episode: 2, season: 1, title: "Harbour Nine" },
      },
      false,
    ],
  ];
  for (const [a, b, same] of cases) {
    assert.equal(sameThing(a, b), same, `${a.title} / ${b.title}`);
    assert.equal(sameThing(b, a), same);
  }
});

// One film as an archive and as a service know it, and plays of it at a time of 1 May 2026.
const inArchive: Item = {
  duration_seconds: 6000,
  external_ids: { tmdb: "12" },
  id: "movie/12",
  kind: "movie",
  plays_in: "Not known",
  service: "tmdb",
  title: "Amber Tides",
  url: "https://www.themoviedb.org/movie/12",
};
const inPlex: Item = {
  id: "77",
  kind: "movie",
  plays_in: "Plex",
  service: "plex",
  title: "Amber Tides",
  url: "https://app.plex.tv/desktop/#!/77",
};
const on = (time: string, day = "01") => `2026-05-${day}T${time}:00Z`;
const old = (time: string, key: string, more: Partial<Play> = {}) => ({
  at: on(time),
  finished: true,
  item: inArchive,
  key,
  ...more,
});
const plex = (time: string, key: string, more: Partial<Play> = {}) =>
  call(record, {
    at: on(time),
    finished: true,
    item: inPlex,
    key: `history:${key}`,
    ...more,
  });
const importing = (
  plays: readonly ReturnType<typeof old>[],
  name = archive,
  dryRun = false
) =>
  Effect.map(
    call(importArchive, { archive: name, dry_run: dryRun, plays }),
    (counts) => counts.plays
  );
/** What is shown, oldest first: whose it is and when. */
const shown = history.pipe(
  Effect.map((events) =>
    events
      .map(({ at, service }) => `${service} ${at.slice(8, 16)}`)
      .toReversed()
  )
);

/** Shows what is kept when the import comes before the service's report, and after it. */
const bothWays = async (
  archived: readonly ReturnType<typeof old>[],
  reports: readonly Effect.Effect<unknown, unknown, IIIWorker>[]
) => {
  const first = await answer(
    withGate(),
    Effect.gen(function* importFirst() {
      yield* importing(archived);
      yield* Effect.all(reports);
      return yield* shown;
    })
  );
  const last = await answer(
    withGate(),
    Effect.gen(function* importLast() {
      yield* Effect.all(reports);
      yield* importing(archived);
      return yield* shown;
    })
  );
  assert.deepEqual(first, last);
  return first;
};

test("a service that names one viewer still matches an archive that names none", async () => {
  const viewer = "machine:1";
  assert.deepEqual(
    await bothWays([old("20:00", "a")], [plex("20:02", "1", { viewer })]),
    ["plex 01T20:02"]
  );
});

test("where a service has several viewers, the archive's plays match only the one they name", async () => {
  const reports = [
    plex("20:02", "1", { viewer: "machine:1" }),
    plex("20:03", "2", { viewer: "machine:2" }),
  ];
  const run = async (more: Partial<Play>) =>
    await answer(
      withGate(),
      Effect.gen(function* result() {
        yield* Effect.all(reports);
        return yield* importing([old("20:00", "a", more)]);
      })
    );
  const unnamed = await run({});
  const named = await run({ viewer: "machine:2" });
  assert.equal(unnamed.matched, 0);
  assert.equal(named.matched, 1);
});

test("a rewatch begun after the archive's play ended is a play of its own", async () => {
  const live = plex("21:00", "1", { finished: false, position_seconds: 5 });
  assert.deepEqual(await bothWays([old("20:00", "a")], [live]), [
    "tmdb 01T20:00",
    "plex 01T21:00",
  ]);
  // The same play, seen by the service as it ended and resumed past where the archive saw it.
  const same = plex("20:10", "1", { position_seconds: 5900 });
  assert.deepEqual(await bothWays([old("20:00", "a")], [same]), [
    "plex 01T20:10",
  ]);
});

test("the closest plays pair, and the window is the same from either side", async () => {
  assert.deepEqual(await bothWays([old("20:00", "a")], [plex("21:30", "1")]), [
    "plex 01T21:30",
  ]);
  const short = { ...inArchive, duration_seconds: 1500 };
  const kept = await answer(
    withGate(),
    Effect.gen(function* result() {
      yield* plex("20:26", "1");
      yield* importing([
        old("20:00", "a", { item: short }),
        old("20:25", "b", { item: short }),
      ]);
      return yield* shown;
    })
  );
  assert.deepEqual(kept, ["tmdb 01T20:00", "plex 01T20:26"]);
});

test("a play that changed in the archive is matched afresh", async () => {
  const half = { finished: false, position_seconds: 3000 };
  const moved = await answer(
    withGate(),
    Effect.gen(function* result() {
      yield* plex("20:00", "1");
      yield* importing([old("20:00", "a", half)]);
      const before = yield* shown;
      const counts = yield* importing([
        old("20:00", "a", { at: on("20:00", "20") }),
      ]);
      return { after: yield* shown, before, counts };
    })
  );
  assert.deepEqual(moved.before, ["plex 01T20:00"]);
  assert.equal(moved.counts.updated, 1);
  assert.deepEqual(moved.after, ["plex 01T20:00", "tmdb 20T20:00"]);

  const onto = await answer(
    withGate(),
    Effect.gen(function* result() {
      yield* plex("20:01", "1", { at: on("20:01", "20") });
      yield* importing([old("20:00", "a", half)]);
      yield* importing([old("20:00", "a", { at: on("20:00", "20") })]);
      return yield* shown;
    })
  );
  assert.deepEqual(onto, ["plex 20T20:01"]);

  const noRepeat = await answer(
    withGate(),
    Effect.gen(function* result() {
      yield* importing([old("20:00", "a"), old("20:10", "b")]);
      const before = yield* shown;
      yield* importing([
        old("20:00", "a"),
        old("20:10", "b", { at: on("20:10", "20") }),
      ]);
      const after = yield* shown;
      // And when the first moves instead, what stood behind it shows.
      yield* importing([
        old("20:00", "a", { at: on("20:00", "09") }),
        old("20:10", "b"),
      ]);
      return { after, before, swapped: yield* shown };
    })
  );
  assert.deepEqual(noRepeat.before, ["tmdb 01T20:00"]);
  assert.deepEqual(noRepeat.after, ["tmdb 01T20:00", "tmdb 20T20:10"]);
  assert.deepEqual(noRepeat.swapped, ["tmdb 01T20:10", "tmdb 09T20:00"]);
});

test("taking one of two archives out brings no double back", async () => {
  const result = await answer(
    withGate(),
    Effect.gen(function* result() {
      yield* importing([
        old("20:00", "a"),
        old("20:00", "z", { at: on("20:00", "09") }),
      ]);
      yield* importing(
        [old("20:01", "b"), old("20:01", "y", { at: on("20:01", "09") })],
        "trakt"
      );
      const both = yield* shown;
      yield* plex("20:02", "1");
      yield* call(removeArchive, { archive });
      const one = yield* shown;
      yield* call(removeArchive, { archive: "trakt" });
      return { both, none: yield* shown, one };
    })
  );
  assert.deepEqual(result.both, ["tmdb 01T20:00", "tmdb 09T20:00"]);
  // The film Plex has stays Plex's; the other shows from the archive that is left.
  assert.deepEqual(result.one, ["plex 01T20:02", "tmdb 09T20:01"]);
  assert.deepEqual(result.none, ["plex 01T20:02"]);
});

test("a corrected play of the archive is still known when a service reports the original", async () => {
  const result = await answer(
    withGate(),
    Effect.gen(function* result() {
      yield* importing([
        old("20:00", "a"),
        old("20:00", "b", { at: on("20:00", "09") }),
      ]);
      const events = yield* history;
      const idOf = (key: string) =>
        events.find((event) => event.key === key)?.id ?? key;
      yield* call(correct, {
        id: idOf("a"),
        item: { ...inArchive, title: "Another Film" },
      });
      yield* call(correct, { at: on("12:00", "25"), id: idOf("b") });
      yield* plex("20:02", "1");
      yield* plex("20:02", "2", { at: on("20:02", "09") });
      const again = yield* plex("20:02", "1");
      return { again, events: yield* history };
    })
  );
  assert.equal(result.again.change, "unchanged");
  assert.deepEqual(
    result.events.map(({ at, item, service }) => [
      service,
      item.id,
      item.title,
      at.slice(8, 16),
    ]),
    [
      ["plex", "77", "Amber Tides", "25T12:00"],
      ["plex", "77", "Another Film", "01T20:02"],
    ]
  );
});

const forgetting = (time: string) =>
  Effect.flatMap(
    plex(time, "1", { finished: false, position_seconds: 60 }),
    ({ event }) => approvedForget(event.id)
  );

const afterForgetting = async (time: string) =>
  await answer(
    withGate(),
    Effect.gen(function* result() {
      yield* forgetting(time);
      yield* importing([old("20:30", "a", { started_at: on("18:25") })]);
      return yield* shown;
    })
  );

test("a start the person forgot does not swallow a viewing that outlasts it", async () => {
  assert.deepEqual(await afterForgetting("18:30"), ["tmdb 01T20:30"]);
  // The rest of the forgotten viewing itself stays forgotten.
  assert.deepEqual(await afterForgetting("19:00"), []);
});

test("a rating, a list's name and a place on it are brought up to date", async () => {
  const later = exportLines.map((each) => {
    if ("review" in each) {
      return { review: { ...each.review, rating: 90 } };
    }
    return "collection" in each && each.collection.id === "col_2"
      ? { collection: { ...each.collection, name: "At the sea" } }
      : each;
  });
  const result = await answer(
    withGate(),
    Effect.gen(function* result() {
      const { entries, ...rest } = readRyot(exported());
      yield* bring({ ...rest, entries });
      const next = readRyot(exported(later));
      const turned = {
        ...next,
        entries: next.entries.map((entry) => ({
          ...entry,
          position: entry.position + 5,
        })),
      };
      const dry = yield* bring(turned, true);
      const changed = yield* bring(turned);
      const again = yield* bring(turned);
      const { ratings } = yield* call(listRatings, {});
      return { again, changed, dry, ratings };
    })
  );
  assert.deepEqual(result.dry, result.changed);
  assert.equal(result.changed.ratings.updated, 1);
  assert.equal(result.changed.lists.updated, 1);
  assert.equal(result.changed.entries.updated, 3);
  assert.equal(result.again.entries.already, 3);
  assert.equal(result.again.lists.already, 2);
  assert.equal(result.ratings[0]?.rating, 9);
});

test("what Ryot marks and the history cannot say is counted", () => {
  const { leftOut, plays } = readRyot(
    exported([
      ...exportLines,
      seen("see_10", "met_a", null, { state: "dropped" }),
      seen("see_11", "met_a", null, { state: "completed" }),
    ])
  );
  assert.equal(plays.length, 9);
  assert.equal(leftOut["mark dropped of a play kept unfinished"], 1);
  assert.equal(
    leftOut["end of a play, taken from when Ryot last changed it"],
    1
  );
});

test("a source that hears of a play only as it ends gives no real start", async () => {
  // Began a second after the service had it finished, and "ran" for a second.
  const heard = old("20:00", "a", {
    at: "2026-05-01T20:00:02Z",
    started_at: "2026-05-01T20:00:01Z",
  });
  assert.deepEqual(await bothWays([heard], [plex("20:00", "1")]), [
    "plex 01T20:00",
  ]);
});

test("a finished viewing is not hidden behind a start that cannot have become it", async () => {
  const start = plex("20:00", "1", { finished: false, position_seconds: 30 });
  assert.deepEqual(
    await bothWays([old("22:00", "a", { started_at: on("20:20") })], [start]),
    ["plex 01T20:00", "tmdb 01T22:00"]
  );
  // The other way round the service has the whole of it, and the archive only its start.
  const half = old("20:00", "a", { finished: false, position_seconds: 30 });
  assert.deepEqual(await bothWays([half], [plex("22:00", "1")]), [
    "plex 01T22:00",
  ]);
});

test("two plays of an item of unknown length at one time are one", async () => {
  const { duration_seconds: _, ...unknown } = inArchive;
  const kept = await answer(
    withGate(),
    Effect.gen(function* result() {
      yield* importing([
        old("20:00", "a", { item: unknown }),
        old("20:00", "b", { item: unknown }),
      ]);
      return yield* shown;
    })
  );
  assert.deepEqual(kept, ["tmdb 01T20:00"]);
});

test("a new title or length in the archive undoes no pair", async () => {
  const result = await answer(
    withGate(),
    Effect.gen(function* result() {
      const { event } = yield* plex("20:02", "1");
      yield* importing([old("20:00", "a")]);
      yield* call(correct, { at: on("12:00", "25"), id: event.id });
      const counts = yield* importing([
        old("20:00", "a", {
          item: { ...inArchive, duration_seconds: 6060, title: "Marées" },
        }),
      ]);
      return { counts, kept: yield* shown };
    })
  );
  assert.equal(result.counts.updated, 1);
  assert.deepEqual(result.kept, ["plex 25T12:00"]);
});

test("a play that moves in one archive leaves the other archive's to show", async () => {
  const kept = await answer(
    withGate(),
    Effect.gen(function* result() {
      yield* importing([old("20:00", "a")]);
      yield* importing([old("20:01", "b")], "trakt");
      yield* importing([old("20:00", "a", { at: on("20:00", "20") })]);
      return yield* shown;
    })
  );
  assert.deepEqual(kept, ["tmdb 01T20:01", "tmdb 20T20:00"]);
});

test("what the archive said is forgotten once it says something else", async () => {
  const kept = await answer(
    withGate(),
    Effect.gen(function* result() {
      yield* importing([old("20:00", "a")]);
      const [event] = yield* history;
      const id = event?.id ?? "";
      yield* call(correct, { id, note: "mine" });
      yield* call(correct, { id, note: null });
      yield* importing([old("20:00", "a", { at: on("20:00", "20") })]);
      yield* plex("20:01", "1", { at: on("20:01", "20") });
      return yield* shown;
    })
  );
  assert.deepEqual(kept, ["plex 20T20:01"]);
});

test("a named viewer's archive matches a service's play that names nobody", async () => {
  assert.deepEqual(
    await bothWays(
      [old("20:00", "a", { viewer: "machine:1" })],
      [plex("20:02", "1")]
    ),
    ["plex 01T20:02"]
  );
});

test("a line of an unknown kind is refused, and an unknown length is counted", () => {
  assert.throws(
    () => readRyot(`{"users":1}\n{"podcast":{"title":"Private"}}`),
    /^Error: Line 2 of the export does not read\.$/u
  );
  const { leftOut } = readRyot(
    exported([
      ...exportLines,
      seen("see_12", "met_c", null, { episode: 3, season: 1 }),
    ])
  );
  assert.equal(leftOut["how far a play got, in an item of unknown length"], 1);
});

test("a service's play that ends only after the import still takes the archive's place", async () => {
  const reports = [
    plex("20:00", "1", { finished: false, position_seconds: 30 }),
    plex("22:16", "1"),
  ];
  assert.deepEqual(
    await bothWays([old("22:15", "a", { started_at: on("20:00") })], reports),
    ["plex 01T22:16"]
  );
  const between = await answer(
    withGate(),
    Effect.gen(function* result() {
      const [start, end] = reports;
      yield* start ?? Effect.void;
      yield* importing([
        old("22:15", "a"),
        old("20:00", "b", { at: on("20:00", "09") }),
      ]);
      const during = yield* shown;
      yield* end ?? Effect.void;
      return { after: yield* shown, during };
    })
  );
  assert.deepEqual(between.during, [
    "plex 01T20:00",
    "tmdb 01T22:15",
    "tmdb 09T20:00",
  ]);
  assert.deepEqual(between.after, ["plex 01T22:16", "tmdb 09T20:00"]);
});

test("a repeat shows again when its first turns out to be another film, call by call", async () => {
  const kept = await answer(
    withGate(),
    Effect.gen(function* result() {
      yield* importing([old("20:00", "a"), old("20:10", "b")]);
      yield* importing([
        old("20:00", "a", {
          item: { ...inArchive, external_ids: { tmdb: "99" }, id: "movie/99" },
        }),
      ]);
      yield* importing([old("20:10", "b")]);
      return yield* shown;
    })
  );
  assert.deepEqual(kept, ["tmdb 01T20:00", "tmdb 01T20:10"]);
});

test("an end corrected to an earlier day keeps a start before it", async () => {
  const kept = await answer(
    withGate(),
    Effect.gen(function* result() {
      yield* importing([
        old("20:00", "a", {
          at: on("20:00", "09"),
          started_at: on("18:00", "09"),
        }),
      ]);
      const [event] = yield* history;
      yield* call(correct, { at: on("19:00", "09"), id: event?.id ?? "" });
      yield* plex("20:02", "1", {
        at: on("20:02", "09"),
        started_at: on("20:02", "09"),
      });
      return yield* history;
    })
  );
  assert.equal(kept.length, 1);
  assert.equal(kept[0]?.at, on("19:00", "09"));
  assert.equal(kept[0]?.started_at, on("18:00", "09"));
});

test("what the person changed on a service's play outlives the archive's taking its place", async () => {
  const run = async (
    edit: (
      service: string,
      archived: string
    ) => Effect.Effect<unknown, unknown, IIIWorker>
  ) =>
    await answer(
      withGate(),
      Effect.gen(function* result() {
        const { event } = yield* plex("20:00", "1", {
          finished: false,
          position_seconds: 30,
        });
        yield* importing([old("22:15", "a", { started_at: on("20:00") })]);
        const events = yield* history;
        yield* edit(event.id, events.find(({ key }) => key === "a")?.id ?? "");
        yield* plex("22:16", "1");
        yield* plex("22:17", "1", { position_seconds: 5990 });
        return yield* history;
      })
    );
  const noted = await run((service, archived) =>
    Effect.all([
      call(correct, { id: service, note: "Plex's" }),
      call(correct, { id: archived, note: "the archive's" }),
    ])
  );
  assert.deepEqual(
    noted.map(({ note }) => note),
    ["Plex's"]
  );
  const corrected = await run((service, archived) =>
    Effect.all([
      call(correct, {
        id: service,
        position_seconds: 77,
        started_at: on("19:30"),
      }),
      call(correct, { id: archived, note: "the archive's" }),
    ])
  );
  assert.deepEqual(
    corrected.map((event) => [
      event.started_at,
      event.position_seconds,
      event.note,
    ]),
    [[on("19:30"), 77, "the archive's"]]
  );
  // Forgetting the double leaves the play that was kept.
  const tidied = await run((_, archived) => approvedForget(archived));
  assert.deepEqual(
    tidied.map(({ service }) => service),
    ["plex"]
  );
});

const listed = (item: Partial<Item>, position: number) => ({
  item: { ...inPlex, ...item },
  list: "l",
  position,
});

test("one id in two accounts, or of two services, is two items of a list", async () => {
  const list = { key: "l", kind: "watchlist", name: "Mixed" } as const;
  const entries = [
    listed({ account: "home", title: "At home" }, 0),
    listed({ account: "parents", title: "At the parents'" }, 1),
    listed({ id: "78", title: "Alone" }, 2),
    listed({ service: "other", title: "Elsewhere" }, 3),
  ];
  const mixed = { list: "ryot:l", service: "watching" };
  const result = await answer(
    withGate([...ownListsLive]),
    Effect.gen(function* result() {
      const read = Effect.map(call(listListItems, mixed), (page) =>
        page.entries.map(({ item }) => [item.title, item.account])
      );
      const input = { archive, entries, lists: [list] };
      const first = yield* call(importArchive, input);
      const second = yield* call(importArchive, input);
      const before = yield* read;
      const refused = yield* Effect.flip(
        call(removeFromList, { ...mixed, item_id: "77" })
      );
      const untouched = yield* read;
      yield* call(removeFromList, { ...mixed, item_id: "78" });
      const after = yield* read;
      // Said whose it is, exactly that one goes, and comes back.
      const parents = {
        ...mixed,
        item_account: "parents",
        item_id: "77",
        item_service: "plex",
      };
      yield* call(removeFromList, parents);
      const named = yield* read;
      // One of the two is off already: the id alone still names both.
      const still = yield* Effect.flip(
        call(removeFromList, { ...mixed, item_id: "77" })
      );
      yield* call(addToList, parents);
      const back = yield* read;
      return {
        after,
        back,
        before,
        first,
        named,
        refused,
        second,
        still,
        untouched,
      };
    })
  );
  assert.equal(result.first.entries.added, 4);
  assert.equal(result.second.entries.already, 4);
  assert.deepEqual(result.before, [
    ["At home", "home"],
    ["At the parents'", "parents"],
    ["Alone", undefined],
    ["Elsewhere", undefined],
  ]);
  assert.equal(result.refused._tag, "NotOffered");
  assert.deepEqual(result.untouched, result.before);
  assert.deepEqual(
    result.after.map(([title]) => title),
    ["At home", "At the parents'", "Elsewhere"]
  );
  assert.deepEqual(
    result.named.map(([title]) => title),
    ["At home", "Elsewhere"]
  );
  assert.equal(result.still._tag, "NotOffered");
  assert.deepEqual(result.back, result.after);
});

test("an item without an account can be named beside one that has it", async () => {
  const list = { key: "l", kind: "watchlist", name: "Mixed" } as const;
  const entries = [
    listed({ account: "home", title: "At home" }, 0),
    listed({ title: "Nobody's" }, 1),
  ];
  const nobodys = {
    item_id: "77",
    item_service: "plex",
    list: "ryot:l",
    service: "watching",
  };
  const shownThen = await answer(
    withGate([...ownListsLive]),
    Effect.gen(function* result() {
      yield* call(importArchive, { archive, entries, lists: [list] });
      const read = Effect.map(
        call(listListItems, { list: "ryot:l", service: "watching" }),
        titles
      );
      yield* call(removeFromList, nobodys);
      const without = yield* read;
      yield* call(addToList, nobodys);
      const wrong = yield* Effect.flip(
        call(removeFromList, { ...nobodys, item_account: "work" })
      );
      yield* call(removeFromList, { ...nobodys, item_account: "home" });
      return { other: yield* read, without, wrong: wrong._tag };
    })
  );
  assert.deepEqual(shownThen, {
    other: ["Nobody's"],
    without: ["At home"],
    wrong: "ServiceFailed",
  });
});
