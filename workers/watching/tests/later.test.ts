// Later, the queue and what to play next: each thing once across every service, in the order the
// person gave, and gone once the history has it finished.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call, implement } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  addToList,
  importArchive,
  listLater,
  listListItems,
  listLists,
  listSubscriptions,
  playNext,
  providerContracts,
  record,
  removeFromLater,
  removeFromList,
  saveForLater,
  ServiceFailed,
  versionLive,
} from "../src/contracts.ts";
import type { Entry, Item, Play } from "../src/contracts.ts";
import { ownListsLive } from "../src/own-lists.ts";
import { withWatching } from "../src/testing.ts";
import { approvedForget, withGate } from "./approved-forget.ts";

const thing = (
  service: string,
  id: string,
  more: Partial<Item> = {}
): Item => ({
  id,
  kind: "video",
  plays_in: service,
  service,
  title: `Title ${id}`,
  url: `https://example.com/${id}`,
  ...more,
});
/** A film, whose catalogue id its title stands for here. */
const film = (service: string, id: string, more: Partial<Item> = {}) => {
  const title = more.title ?? "The Night Train";
  return thing(service, id, {
    external_ids: { imdb: title },
    kind: "movie",
    title,
    ...more,
  });
};
const episode = (id: string, season: number, number: number): Item =>
  thing("plex", id, {
    kind: "episode",
    show: { episode: number, season, title: "Harbour Nine" },
    title: `Part ${number}`,
  });

/** A play long after anything here was saved, or long before. */
const played = (item: Item, more: Partial<Play> = {}): Play => ({
  at: "2099-01-01T20:00:00Z",
  finished: true,
  item,
  ...more,
});
const BEFORE = "2001-01-01T20:00:00Z";

const answer = async <A, E>(
  { run }: ReturnType<typeof withWatching>,
  effect: Effect.Effect<A, E, IIIWorker>
) => {
  const result = await run(effect);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};

const save = (item: Item, place?: number | null) =>
  call(saveForLater, place === undefined ? { item } : { item, place });
const queue = (id: string, place: number | null) =>
  save(thing("youtube", id), place);

const later = Effect.map(call(listLater, {}), ({ waiting }) =>
  waiting.map(({ item, place }) => `${place ?? "-"} ${item.id}`)
);

const dune = (
  service: string,
  id: string,
  external_ids: Item["external_ids"] = {}
) => thing(service, id, { external_ids, kind: "movie", title: "Dune" });
const pilot = (account: string, title: string): Item => ({
  ...episode("8", 1, 1),
  account,
  show: { episode: 1, season: 1, title },
  title: "Pilot",
});
const ofShow = (number: number): Item => ({
  ...episode(`e${number}`, 1, number),
  external_ids: { tmdb: "13" },
});
const unnumbered = (id: string): Item =>
  thing("plex", id, { external_ids: { tmdb: "13" }, kind: "episode" });
const office = (country: string, number: number): Item => ({
  ...episode(`${country}${number}`, 1, number),
  show: { episode: number, season: 1, title: `The Office (${country})` },
});
const shortFilm = (service: string, id: string) =>
  thing(service, id, { external_ids: { imdb: "short" } });
const minutesFromNow = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000).toISOString();
const requeue = (id: string) =>
  call(addToList, { item_id: id, list: "up-next", service: "watching" });
const eight = (account: string, title: string) =>
  film("plex", "8", { account, title });

test("a thing is kept once, and saving it again changes only what is given", async () => {
  const result = await answer(
    withWatching(),
    Effect.gen(function* saving() {
      const item = thing("youtube", "a");
      const first = yield* call(saveForLater, { item, why: "Ada said so" });
      const again = yield* call(saveForLater, { item });
      const queued = yield* call(saveForLater, { item, place: 1 });
      const without = yield* call(saveForLater, { item, why: null });
      return { again, first, queued, waiting: yield* later, without };
    })
  );
  assert.equal(result.first.change, "saved");
  assert.equal(result.first.waiting.why, "Ada said so");
  assert.equal(result.again.change, "unchanged");
  assert.deepEqual(result.again.waiting, result.first.waiting);
  assert.equal(result.queued.change, "changed");
  assert.equal(result.queued.waiting.why, "Ada said so");
  assert.equal(result.queued.waiting.place, 1);
  assert.equal(result.queued.waiting.on[0]?.list, "up-next");
  assert.equal(result.without.waiting.why, undefined);
  assert.deepEqual(result.waiting, ["1 a"]);
});

test("the queue keeps the order it is given, whatever joins, moves or leaves", async () => {
  const seen = await answer(
    withWatching(),
    Effect.gen(function* queueing() {
      yield* queue("a", 99);
      yield* queue("b", 99);
      yield* queue("c", 1);
      const joined = yield* later;
      yield* queue("c", 3);
      const moved = yield* later;
      yield* queue("a", 2);
      const down = yield* later;
      yield* queue("b", null);
      const left = yield* later;
      yield* call(removeFromLater, { item: thing("youtube", "a") });
      return { down, joined, left, moved, removed: yield* later };
    })
  );
  assert.deepEqual(seen.joined, ["1 c", "2 a", "3 b"]);
  assert.deepEqual(seen.moved, ["1 a", "2 b", "3 c"]);
  assert.deepEqual(seen.down, ["1 b", "2 a", "3 c"]);
  assert.deepEqual(seen.left, ["1 a", "2 c", "- b"]);
  assert.deepEqual(seen.removed, ["1 c", "- b"]);
});

test("what is finished since leaves, on whichever service, and comes back when that play is forgotten", async () => {
  const seen = await answer(
    withGate(),
    Effect.gen(function* finishing() {
      yield* call(record, played(film("plex", "7"), { at: BEFORE }));
      yield* call(saveForLater, { item: film("nebula", "n"), place: 1 });
      yield* call(saveForLater, { item: thing("youtube", "a"), place: 2 });
      const seenLongAgo = yield* later;
      const { event } = yield* call(record, played(film("plex", "7")));
      const gone = yield* call(listLater, {});
      const after = yield* later;
      yield* approvedForget(event.id);
      return { after, back: yield* later, gone, seenLongAgo };
    })
  );
  assert.deepEqual(seen.seenLongAgo, ["1 n", "2 a"]);
  assert.deepEqual(seen.after, ["1 a"]);
  assert.equal(seen.gone.left_out.finished, 1);
  assert.deepEqual(seen.back, ["1 n", "2 a"]);
});

test("a play that was begun finishes nothing", async () => {
  const seen = await answer(
    withWatching(),
    Effect.gen(function* playing() {
      yield* save(film("plex", "7"));
      yield* call(record, played(film("plex", "7"), { finished: false }));
      return yield* later;
    })
  );
  assert.deepEqual(seen, ["- 7"]);
});

test("where several people watch, only the person's own plays finish a thing, and it says so", async () => {
  const video = thing("youtube", "v");
  const watch = Effect.gen(function* watching() {
    yield* save(video);
    // One Ada played, and never saved, is what shows that two people watch here.
    yield* call(record, played(thing("youtube", "x"), { viewer: "ada" }));
    yield* call(record, played(video, { viewer: "ben" }));
    const { left_out, problems } = yield* call(listLater, {});
    const { change } = yield* save(video);
    return {
      change,
      finished: left_out.finished,
      problems: problems.map(({ code, service }) => `${service}:${code}`),
      waiting: yield* later,
    };
  });
  assert.deepEqual(await answer(withWatching(), watch), {
    change: "unchanged",
    finished: 0,
    problems: ["youtube:several_viewers"],
    waiting: ["- v"],
  });
  assert.deepEqual(
    await answer(withWatching([], { my_viewers: ["ada"] }), watch),
    { change: "unchanged", finished: 0, problems: [], waiting: ["- v"] }
  );
  // A name of another service's says nothing of this one.
  const { problems } = await answer(
    withWatching([], { my_viewers: ["somebody"] }),
    watch
  );
  assert.deepEqual(problems, ["youtube:several_viewers"]);
  // Finished by the person themselves, saving it again makes it wait again.
  const ben = await answer(withWatching([], { my_viewers: ["ben"] }), watch);
  assert.deepEqual([ben.change, ben.finished, ben.problems], ["saved", 1, []]);
});

test("two films of one name stay two, and saving one leaves the other as it was", async () => {
  const seen = await answer(
    withWatching(),
    Effect.gen(function* remaking() {
      yield* call(record, played(dune("nebula", "old", { imdb: "1984" })));
      yield* call(saveForLater, {
        item: dune("plex", "1", { imdb: "2021" }),
        place: 1,
        why: "the new one",
      });
      yield* save(dune("plex", "2", { imdb: "1984b" }));
      // One no catalogue knows joins none of its name.
      yield* save(dune("mubi", "3"));
      // Another service's copy of the first takes its line on, with its reason and place.
      const { change, waiting: taken } = yield* save(
        dune("mubi", "4", { imdb: "2021", tmdb: "9" })
      );
      const { waiting } = yield* call(listLater, {});
      return { change, taken, waiting };
    })
  );
  assert.deepEqual(
    [seen.change, seen.taken.place, seen.taken.why],
    ["changed", 1, "the new one"]
  );
  assert.deepEqual(
    seen.waiting
      .map(({ item }) => item.id)
      .toSorted((a, b) => a.localeCompare(b)),
    ["2", "3", "4"]
  );
});

test("a play that only names its account beside it finishes that account's thing, whatever it is called now", async () => {
  const seen = await answer(
    withWatching(),
    Effect.gen(function* renaming() {
      yield* save(thing("youtube", "v", { account: "home" }));
      const renamed = played(thing("youtube", "v", { title: "New title" }));
      yield* call(record, { ...renamed, account: "parents" });
      const waits = yield* later;
      yield* call(record, {
        ...renamed,
        account: "home",
        at: "2099-03-01T20:00:00Z",
      });
      return { gone: yield* later, waits };
    })
  );
  assert.deepEqual([seen.waits, seen.gone], [["- v"], []]);
});

test("a line keeps the catalogue ids it had, and is still found by them", async () => {
  const seen = await answer(
    withWatching(),
    Effect.gen(function* keeping() {
      yield* save(dune("plex", "1", { imdb: "x", tmdb: "y" }));
      yield* save(dune("plex", "1", { imdb: "x" }));
      yield* call(record, played(dune("mubi", "2", { tmdb: "y" })));
      return yield* later;
    })
  );
  assert.deepEqual(seen, []);
});

test("somebody else's half-watched film is not the person's progress", async () => {
  const item = film("plex", "7");
  const read = Effect.gen(function* reading() {
    yield* save(item);
    for (const viewer of ["ada", "ben"]) {
      yield* call(
        record,
        played(item, {
          at: viewer === "ada" ? BEFORE : "2002-01-01T20:00:00Z",
          finished: false,
          position_seconds: viewer === "ada" ? 60 : 1200,
          viewer,
        })
      );
    }
    const { suggestions } = yield* call(playNext, {});
    return suggestions[0]?.progress?.position_seconds;
  });
  assert.equal(
    await answer(withWatching([], { my_viewers: ["ada"] }), read),
    60
  );
});

test("one id that two servers give to two things of one title is two things", async () => {
  const seen = await answer(
    withWatching(),
    Effect.gen(function* piloting() {
      yield* call(saveForLater, {
        item: pilot("home", "Harbour Nine"),
        why: "Ada said so",
      });
      const second = yield* save(pilot("parents", "Quiet Hills"));
      // The same video is one, whichever account it was read through.
      yield* save(thing("youtube", "v", { account: "work" }));
      const again = yield* save(thing("youtube", "v", { account: "home" }));
      const { total } = yield* call(listLater, {});
      return { again: again.change, second, total };
    })
  );
  assert.equal(seen.second.change, "saved");
  assert.equal(seen.second.waiting.why, undefined);
  assert.deepEqual([seen.again, seen.total], ["changed", 3]);
});

test("episodes that carry their show's catalogue id stay episodes", async () => {
  const seen = await answer(
    withWatching(),
    Effect.gen(function* watching() {
      yield* save(ofShow(1));
      yield* save(ofShow(2));
      yield* call(record, played(ofShow(1)));
      return yield* later;
    })
  );
  assert.deepEqual(seen, ["- e2"]);
});

test("what was saved again after it was finished waits, though that play still runs its credits", async () => {
  const now = Date.now();
  const at = (minutes: number) =>
    new Date(now + minutes * 60_000).toISOString();
  const item = film("plex", "7");
  const seen = await answer(
    withWatching(),
    Effect.gen(function* rolling() {
      const play = { key: "p", started_at: at(-100) };
      yield* call(record, played(item, { ...play, at: at(-1) }));
      yield* save(item);
      yield* call(record, played(item, { ...play, at: at(5) }));
      const waits = yield* later;
      yield* call(
        record,
        played(item, { at: at(300), key: "q", started_at: at(200) })
      );
      return { gone: yield* later, waits };
    })
  );
  assert.deepEqual([seen.waits, seen.gone], [["- 7"], []]);
});

test("one server's film is not finished by the other's of the same id", async () => {
  const seen = await answer(
    withWatching(),
    Effect.gen(function* serving() {
      yield* save(eight("home", "Eight"));
      const { account: _, ...item } = eight("parents", "Another Eight");
      yield* call(record, { ...played(item), account: "parents" });
      const waits = yield* later;
      yield* call(record, {
        ...played(film("plex", "8", { title: "Eight" }), {
          at: "2099-02-01T20:00:00Z",
        }),
        account: "home",
      });
      return { gone: yield* later, waits };
    })
  );
  assert.deepEqual([seen.waits, seen.gone], [["- 8"], []]);
});

const plex = providerContracts("plex");
const nebula = providerContracts("nebula");
const list = (
  service: string,
  id: string,
  kind: "watch_later" | "playlist"
) => ({
  editable: true,
  id,
  kind,
  name: `${service} ${id}`,
  service,
});
const show = (service: string): Item =>
  thing(service, `${service}-show`, {
    external_ids: { tmdb: "13" },
    kind: "show",
  });
const holding = (service: string, entries: readonly Entry[]) => {
  const contracts = providerContracts(service);
  return [
    versionLive(service),
    implement(contracts.lists, () =>
      Effect.succeed({
        account: "default",
        lists: [list(service, "watchlist", "watch_later")],
        next_cursor: null,
      })
    ),
    implement(contracts.listItems, () =>
      Effect.succeed({ account: "default", entries, next_cursor: null })
    ),
  ];
};

const services = [
  versionLive("plex"),
  versionLive("nebula"),
  implement(plex.lists, ({ account = "home" }) =>
    Effect.succeed({
      account,
      lists: [
        list("plex", "watchlist", "watch_later"),
        list("plex", "mix", "playlist"),
      ],
      next_cursor: null,
    })
  ),
  implement(plex.listItems, ({ account = "home", list: asked }) =>
    Effect.succeed({
      account,
      entries:
        asked === "mix"
          ? [{ item: film("plex", "never", { title: "Only on a playlist" }) }]
          : [
              { added_at: "2026-01-02T00:00:00Z", item: film("plex", "7") },
              {
                item: film("plex", "8", {
                  title: account === "home" ? "Eight" : "Another Eight",
                }),
              },
            ],
      next_cursor: asked === "mix" ? null : "more",
    })
  ),
  implement(nebula.lists, () =>
    Effect.succeed({
      account: "default",
      lists: [
        list("nebula", "later", "watch_later"),
        list("nebula", "broken", "watch_later"),
      ],
      next_cursor: null,
    })
  ),
  implement(nebula.listItems, ({ list: asked }) =>
    asked === "broken"
      ? Effect.fail(
          new ServiceFailed({
            code: "refused",
            reason: "not today",
            service: "nebula",
          })
        )
      : Effect.succeed({
          account: "default",
          entries: [{ item: film("nebula", "n") }],
          next_cursor: null,
        })
  ),
];

test("Later reads the watchlist through each account the service suggests", async () => {
  const { waiting } = await answer(
    withWatching([
      ...services,
      implement(plex.accounts, () =>
        Effect.succeed({ accounts: ["home", "b"] })
      ),
    ]),
    call(listLater, { services: ["plex"] })
  );
  assert.deepEqual(
    waiting
      .filter(({ item }) => item.id === "8")
      .map(({ item, on }) => [item.title, on[0]?.account]),
    [
      ["Eight", "home"],
      ["Another Eight", "b"],
    ]
  );
});

test("a list read only in part, and subscriptions, give what they could and say what is missing", async () => {
  const incomplete = { code: "unavailable", reason: "two links are missing" };
  const [items, waits, follows] = await answer(
    withWatching([
      versionLive("plex"),
      implement(plex.lists, () =>
        Effect.succeed({
          account: "home",
          lists: [list("plex", "watchlist", "watch_later")],
          next_cursor: null,
        })
      ),
      implement(plex.listItems, () =>
        Effect.succeed({
          account: "home",
          entries: [{ item: film("plex", "7") }],
          incomplete,
          next_cursor: null,
        })
      ),
      implement(plex.subscriptions, () =>
        Effect.succeed({
          account: "home",
          incomplete,
          next_cursor: null,
          subscriptions: [],
        })
      ),
    ]),
    Effect.all([
      call(listListItems, { list: "watchlist", service: "plex" }),
      call(listLater, {}),
      call(listSubscriptions, {}),
    ])
  );
  const problem = {
    code: "unavailable",
    message: "plex (unavailable): two links are missing",
    service: "plex",
  };
  assert.deepEqual(
    items.entries.map(({ item }) => item.id),
    ["7"]
  );
  assert.deepEqual(items.problems, [problem]);
  assert.deepEqual(follows.problems, [problem]);
  assert.deepEqual(
    waits.waiting.map(({ item }) => item.id),
    ["7"]
  );
  const { name } = list("plex", "watchlist", "watch_later");
  assert.deepEqual(waits.problems, [
    { ...problem, message: `${name}: ${problem.message}` },
  ]);
});

test("a service read only in part gives what it could, and says why the rest is missing", async () => {
  const seen = await answer(
    withWatching([
      versionLive("plex"),
      implement(plex.lists, () =>
        Effect.succeed({
          account: "home",
          incomplete: { code: "unavailable", reason: "the server is away" },
          lists: [list("plex", "watchlist", "watch_later")],
          next_cursor: null,
        })
      ),
      implement(plex.listItems, () =>
        Effect.succeed({
          account: "home",
          entries: [{ item: film("plex", "7") }],
          next_cursor: null,
        })
      ),
    ]),
    Effect.all([call(listLists, {}), call(listLater, {})])
  );
  const [lists, waits] = seen;
  assert.ok(lists.lists.some(({ id }) => id === "watchlist"));
  assert.deepEqual(
    waits.waiting.map(({ item }) => item.id),
    ["7"]
  );
  for (const { problems } of seen) {
    assert.deepEqual(problems, [
      {
        code: "unavailable",
        message: "plex (unavailable): the server is away",
        service: "plex",
      },
    ]);
  }
});

test("the services' own lists are taken in, each thing once with every list it is on", async () => {
  const seen = await answer(
    withWatching(services),
    Effect.gen(function* taking() {
      const all = yield* call(listLater, {});
      yield* call(saveForLater, {
        item: film("plex", "7", { account: "home" }),
        place: 1,
        why: "for Sunday",
      });
      const saved = yield* call(listLater, {});
      const none = yield* call(listLater, { services: [] });
      const both = yield* call(listLater, {
        accounts: { plex: ["home", "parents"] },
        services: ["plex"],
      });
      return { all, both, none, saved };
    })
  );
  assert.deepEqual(
    seen.all.waiting.map(({ item, on }) => [
      item.id,
      on.map(({ list: id, service }) => `${service}/${id}`),
    ]),
    [
      ["7", ["plex/watchlist", "nebula/later"]],
      ["8", ["plex/watchlist"]],
    ]
  );
  assert.deepEqual(
    seen.all.problems
      .map(({ code, service }) => `${service}:${code}`)
      .toSorted(),
    ["nebula:refused", "plex:cut_short"]
  );
  const [first] = seen.saved.waiting;
  assert.equal(first?.why, "for Sunday");
  assert.equal(first?.place, 1);
  assert.ok((first?.saved_at ?? "") > "2026-12");
  assert.deepEqual(
    first?.on.map(({ service }) => service),
    ["watching", "plex", "nebula"]
  );
  assert.equal(seen.saved.total, 2);
  assert.deepEqual([seen.none.total, seen.none.problems], [1, []]);
  // Two servers give one id to different films, and the same film is one all the same.
  assert.deepEqual(seen.both.waiting.map(({ item }) => item.title).toSorted(), [
    "Another Eight",
    "Eight",
    "The Night Train",
  ]);
});

test("what is taken off here does not come back from a service's list, until it is saved again", async () => {
  const item = film("nebula", "n");
  const seen = await answer(
    withWatching(services),
    Effect.gen(function* removing() {
      const only = yield* call(removeFromLater, { item });
      const gone = yield* later;
      const again = yield* call(removeFromLater, { item });
      const { change } = yield* call(saveForLater, { item, why: "after all" });
      const kept = yield* call(removeFromLater, { item });
      const back = yield* call(saveForLater, { item });
      return { again, back, change, gone, kept, only, waiting: yield* later };
    })
  );
  assert.deepEqual(
    [seen.only, seen.again, seen.kept].map((each) => each.was_kept_here),
    [false, false, true]
  );
  assert.deepEqual(seen.gone, ["- 8"]);
  assert.equal(seen.change, "saved");
  assert.equal(seen.back.waiting.why, "after all");
  assert.deepEqual(seen.waiting, ["- n", "- 8"]);
});

test("a show on two watchlists is one, and a list's own date decides whichever service comes first", async () => {
  const undated = [{ item: film("a", "1") }, { item: show("a") }];
  const dated = [
    { added_at: "2026-01-02T00:00:00Z", item: film("b", "2") },
    { item: show("b") },
  ];
  const read = Effect.gen(function* reading() {
    yield* call(record, played(film("c", "3"), { at: BEFORE }));
    const { left_out, waiting } = yield* call(listLater, {});
    const second = yield* call(listLater, { limit: 1, offset: 1 });
    return {
      left_out,
      on: waiting.map(({ on }) => on.length),
      second: second.waiting.length,
      total: second.total,
    };
  });
  const expected = {
    left_out: { finished: 0, taken_off: 0 },
    on: [2, 2],
    second: 1,
    total: 2,
  };
  for (const [first, last] of [
    [undated, dated],
    [dated, undated],
  ] as const) {
    const layer = withWatching([...holding("a", first), ...holding("b", last)]);
    // oxlint-disable-next-line eslint/no-await-in-loop -- one order after the other
    assert.deepEqual(await answer(layer, read), expected);
  }
});

test("things linked by a third are one, in any order, and a play of any of them finishes it", async () => {
  const linked = [
    { item: dune("a", "1", { imdb: "x" }) },
    { item: dune("b", "2", { imdb: "x", tmdb: "y" }) },
    { item: dune("c", "3", { tmdb: "y" }) },
  ] as const;
  for (const order of [
    [0, 1, 2],
    [0, 2, 1],
    [2, 0, 1],
  ] as const) {
    const layer = withWatching(
      order.flatMap((index) =>
        holding(linked[index].item.service, [linked[index]])
      )
    );
    // oxlint-disable-next-line eslint/no-await-in-loop -- one order after the other
    const seen = await answer(
      layer,
      Effect.gen(function* linking() {
        const before = yield* call(listLater, {});
        // Two of them saved, which nothing links but the third.
        yield* call(saveForLater, { item: linked[0].item, why: "first" });
        yield* call(saveForLater, { item: linked[2].item, place: 1 });
        const saved = yield* call(listLater, {});
        yield* call(record, played(dune("d", "4", { tmdb: "y" })));
        const { left_out, total } = yield* call(listLater, {});
        return { left_out, before, saved: saved.waiting, total };
      })
    );
    assert.equal(seen.before.total, 1);
    assert.equal(seen.saved.length, 1);
    assert.equal(seen.saved[0]?.why, "first");
    assert.deepEqual(
      seen.saved[0].on
        .map(({ item_id, list: on }) => `${on} ${item_id}`)
        .toSorted((a, b) => a.localeCompare(b)),
      ["later 1", "up-next 3", "watchlist 1", "watchlist 2", "watchlist 3"]
    );
    assert.deepEqual(
      [seen.total, seen.left_out],
      [0, { finished: 1, taken_off: 0 }]
    );
  }
});

test("saving what joins two saved lines keeps the place and every reason, and taking it off takes both", async () => {
  const first = dune("a", "1", { imdb: "x" });
  const second = dune("b", "2", { tmdb: "y" });
  const both = dune("c", "3", { imdb: "x", tmdb: "y" });
  const joined = await answer(
    withWatching(),
    Effect.gen(function* joining() {
      yield* call(saveForLater, { item: first, why: "Ada" });
      yield* call(saveForLater, { item: second, place: 1, why: "Ben" });
      const { waiting } = yield* save(both);
      return { total: (yield* later).length, waiting };
    })
  );
  assert.deepEqual(
    [joined.total, joined.waiting.place, joined.waiting.why],
    [1, 1, "Ben; Ada"]
  );
  // Joined only by a service's list: the item as the list gives it leads to both lines.
  const removed = await answer(
    withWatching(holding("c", [{ item: both }])),
    Effect.gen(function* removing() {
      yield* save(first, 1);
      yield* save(second, 2);
      yield* save(thing("youtube", "last"), 3);
      const { waiting } = yield* call(listLater, {});
      const [shown] = waiting;
      assert.ok(shown !== undefined);
      yield* call(removeFromLater, { item: shown.item });
      const after = yield* call(listLater, {});
      return { after, waiting };
    })
  );
  assert.deepEqual(
    removed.waiting.map(({ item, place, why }) => [item.id, place, why]),
    [
      ["1", 1, undefined],
      ["last", 2, undefined],
    ]
  );
  assert.deepEqual(
    [removed.after.total, removed.after.left_out],
    [1, { finished: 0, taken_off: 1 }]
  );
});

test("the item as the list gives it can be saved again, whatever finished one of its lines", async () => {
  const first = dune("a", "1", { imdb: "x" });
  const second = dune("b", "2", { tmdb: "y" });
  const both = dune("c", "3", { imdb: "x", tmdb: "y" });
  const justNow = played(second, {
    at: minutesFromNow(1),
    started_at: minutesFromNow(-90),
  });
  const joined = await answer(
    withWatching(holding("c", [{ item: both }])),
    Effect.gen(function* again() {
      yield* save(first, 1);
      yield* call(record, justNow);
      yield* save(second);
      const { waiting } = yield* call(listLater, {});
      const [shown] = waiting;
      assert.ok(shown !== undefined);
      yield* save(shown.item, 1);
      const after = yield* call(listLater, {});
      return after.waiting.map(({ on, place }) => [place, on.length]);
    })
  );
  assert.deepEqual(joined, [[1, 2]]);
  const linked = await answer(
    withWatching(),
    Effect.gen(function* linking() {
      yield* save(first);
      yield* call(record, justNow);
      const { change } = yield* save(both);
      return { change, waiting: yield* later };
    })
  );
  assert.deepEqual(linked, { change: "saved", waiting: ["- 3"] });
});

test("adding what already waits in the queue leaves its place, and a line taken off gives none", async () => {
  const first = dune("a", "1", { imdb: "x" });
  const second = dune("b", "2", { tmdb: "y" });
  const both = dune("c", "3", { imdb: "x", tmdb: "y" });
  const seen = await answer(
    withWatching([...ownListsLive, ...holding("c", [{ item: both }])]),
    Effect.gen(function* adding() {
      yield* save(first, 1);
      yield* queue("q", 2);
      yield* save(second, 3);
      yield* requeue("q");
      const same = yield* later;
      yield* call(removeFromList, {
        item_id: "1",
        list: "up-next",
        service: "watching",
      });
      return { same, without: yield* later };
    })
  );
  assert.deepEqual(seen, { same: ["1 1", "2 q"], without: ["1 q", "2 2"] });
});

test("an episode without its numbers is told by its id, not by its show's catalogue id", async () => {
  const waiting = await answer(
    withWatching(),
    Effect.gen(function* saving() {
      yield* save(unnumbered("e1"), 1);
      yield* save(unnumbered("e2"), 2);
      // A number without its season is no better.
      const seasonless = { episode: 5, title: "Harbour Nine" };
      yield* save({ ...unnumbered("e3"), show: seasonless }, 3);
      yield* save({ ...unnumbered("e4"), show: seasonless }, 4);
      return yield* later;
    })
  );
  assert.deepEqual(waiting, ["1 e1", "2 e2", "3 e3", "4 e4"]);
});

test("a show of nearly the same title is another show", async () => {
  const suggestions = await answer(
    withWatching(),
    Effect.gen(function* choosing() {
      yield* call(record, played(office("UK", 1), { at: BEFORE }));
      yield* save(office("US", 2));
      return (yield* call(playNext, {})).suggestions;
    })
  );
  assert.equal(suggestions[0]?.show_so_far, undefined);
});

test("put back by its id during the credits, a finished thing waits again", async () => {
  const now = Date.now();
  const at = (minutes: number) =>
    new Date(now + minutes * 60_000).toISOString();
  const item = thing("youtube", "v");
  const play = { key: "p", started_at: at(-100) };
  const seen = await answer(
    withWatching(ownListsLive),
    Effect.gen(function* putting() {
      yield* save(item, 1);
      yield* call(record, played(item, { ...play, at: at(1) }));
      const gone = yield* later;
      yield* call(addToList, {
        item_id: "v",
        list: "up-next",
        service: "watching",
      });
      yield* call(record, played(item, { ...play, at: at(5) }));
      return { back: yield* later, gone };
    })
  );
  assert.deepEqual([seen.gone, seen.back], [[], ["1 v"]]);
});

test("a video a catalogue knows is finished on any service", async () => {
  const waiting = await answer(
    withWatching(),
    Effect.gen(function* finishing() {
      yield* save(shortFilm("a", "1"));
      yield* call(record, played(shortFilm("b", "2")));
      return yield* later;
    })
  );
  assert.deepEqual(waiting, []);
});

test("more plays than one read brings are all looked at", async () => {
  const seen = await answer(
    withWatching(),
    Effect.gen(function* looking() {
      yield* save(film("plex", "7"));
      const plays = Array.from({ length: 1001 }, (_, n) => ({
        ...played(
          film("tmdb", `${n}`, {
            title: n === 0 ? "The Night Train" : `Film ${n}`,
          }),
          {
            at: new Date(Date.UTC(2099, 0, 1) + n * 86_400_000).toISOString(),
          }
        ),
        key: `k${n}`,
      }));
      for (const from of [0, 500, 1000]) {
        yield* call(importArchive, {
          archive: "old",
          plays: plays.slice(from, from + 500),
        });
      }
      return yield* later;
    })
  );
  assert.deepEqual(seen, []);
});

test("an archive's watchlist is taken in without asking anybody", async () => {
  const seen = await answer(
    withWatching(ownListsLive),
    Effect.gen(function* bringing() {
      yield* call(importArchive, {
        archive: "old",
        entries: [{ item: film("tmdb", "7"), list: "w", position: 1 }],
        lists: [{ key: "w", kind: "watchlist", name: "Watchlist" }],
      });
      const { waiting } = yield* call(listLater, { services: ["watching"] });
      yield* call(removeFromLater, { item: film("tmdb", "7") });
      const { left_out, total } = yield* call(listLater, { services: [] });
      return { left_out, total, waiting };
    })
  );
  assert.deepEqual(
    seen.waiting.map(({ on }) => on),
    [
      [
        {
          item_id: "7",
          item_service: "tmdb",
          list: "old:w",
          name: "Watchlist",
          service: "watching",
        },
      ],
    ]
  );
  assert.deepEqual(
    [seen.total, seen.left_out],
    [0, { finished: 0, taken_off: 1 }]
  );
});

test("Later and Up next are lists of the layer, and count what still waits", async () => {
  const seen = await answer(
    withWatching(ownListsLive),
    Effect.gen(function* listing() {
      const on = { list: "later", service: "watching" } as const;
      yield* call(saveForLater, { item: thing("youtube", "a") });
      yield* call(saveForLater, { item: thing("youtube", "b") });
      yield* call(record, played(thing("youtube", "b")));
      const { lists } = yield* call(listLists, {});
      const { entries } = yield* call(listListItems, on);
      yield* call(removeFromList, { ...on, item_id: "a" });
      const off = yield* later;
      // It was finished meanwhile, and put back it waits again.
      yield* call(record, played(thing("youtube", "a"), { at: BEFORE }));
      yield* call(addToList, { ...on, item_id: "a" });
      return { back: yield* later, entries, lists, off };
    })
  );
  assert.deepEqual(
    seen.lists.map(({ count, kind, name }) => [name, kind, count]),
    [
      ["Later", "watch_later", 1],
      ["Up next", "other", 0],
    ]
  );
  assert.deepEqual(
    seen.entries.map(({ item }) => item.id),
    ["a"]
  );
  assert.deepEqual([seen.off, seen.back], [[], ["- a"]]);
});

test("of two things that share an id, the one its service names is taken off", async () => {
  const waiting = await answer(
    withWatching(ownListsLive),
    Effect.gen(function* removing() {
      yield* save(thing("youtube", "1", { title: "Stays" }));
      yield* save(thing("twitch", "1", { title: "Goes" }));
      yield* call(removeFromList, {
        item_id: "1",
        item_service: "twitch",
        list: "later",
        service: "watching",
      });
      return (yield* call(listLater, {})).waiting;
    })
  );
  assert.deepEqual(
    waiting.map(({ item }) => item.title),
    ["Stays"]
  );
});

test("what to play next says what is known and leaves out what cannot be played, counted", async () => {
  const seen = await answer(
    withWatching([
      versionLive("plex"),
      implement(plex.subscriptions, () =>
        Effect.succeed({
          account: "home",
          next_cursor: null,
          subscriptions: [],
        })
      ),
    ]),
    Effect.gen(function* choosing() {
      yield* call(
        record,
        played(episode("e4", 1, 4), { at: "2026-02-01T20:00:00Z" })
      );
      yield* call(
        record,
        played(
          film("plex", "long", { duration_seconds: 6000, title: "Long" }),
          { at: BEFORE, finished: false, position_seconds: 3000 }
        )
      );
      yield* save(episode("e5", 1, 5));
      yield* save(episode("e7", 1, 7));
      yield* save(
        film("plex", "long", { duration_seconds: 6000, title: "Long" }),
        1
      );
      yield* save(
        film("plex", "soon", {
          published_at: "2099-01-01T00:00:00Z",
          title: "Soon",
        }),
        2
      );
      yield* save(
        thing("youtube", "unborn", { published_at: "2099-01-01T00:00:00Z" })
      );
      yield* save(thing("twitch", "off", { kind: "stream", live: false }));
      const all = yield* call(playNext, {});
      const short = yield* call(playNext, {
        item_kinds: ["movie"],
        limit: 1,
        most_seconds: 3000,
      });
      const shorter = yield* call(playNext, {
        item_kinds: ["movie"],
        most_seconds: 2999,
      });
      return { all, short, shorter };
    })
  );
  const of = (id: string) =>
    seen.all.suggestions.find(({ item }) => item.id === id);
  assert.deepEqual(
    seen.all.suggestions.slice(0, 2).map(({ item }) => item.id),
    ["long", "soon"]
  );
  assert.deepEqual(seen.all.left_out, {
    finished: 0,
    not_out: 1,
    other_kind: 0,
    taken_off: 0,
    too_long: 0,
  });
  assert.deepEqual(of("long")?.progress, {
    at: BEFORE,
    fraction: 0.5,
    position_seconds: 3000,
  });
  assert.equal(of("long")?.service_here, true);
  assert.equal(of("soon")?.not_out, true);
  assert.equal(of("e5")?.service_here, true);
  assert.equal(of("e5")?.show_so_far?.follows, true);
  assert.deepEqual(of("e5")?.show_so_far?.last, {
    at: "2026-02-01T20:00:00Z",
    episode: 4,
    season: 1,
    title: "Part 4",
  });
  assert.equal(of("e7")?.show_so_far?.follows, false);
  assert.deepEqual([seen.short.suggestions.length, seen.short.total], [1, 2]);
  assert.equal(seen.shorter.left_out.too_long, 1);
});

const volume = (id: string, number?: number): Item =>
  thing("audible", id, {
    external_ids: { asin: "B1" },
    kind: "audiobook",
    show:
      number === undefined
        ? { title: "Harbour Nine" }
        : { episode: number, title: "Harbour Nine" },
  });

test("a series of books is not the show filmed of it, and a book is one whatever number its store gives it", async () => {
  const seen = await answer(
    withWatching(),
    Effect.gen(function* reading() {
      yield* call(record, played(episode("e4", 1, 4), { at: BEFORE }));
      yield* call(
        record,
        played(volume("us/B1", 1), { at: "2002-01-01T20:00:00Z" })
      );
      yield* save(episode("e5", 1, 5));
      const { suggestions } = yield* call(playNext, {});
      yield* save(volume("de/B1"));
      const { change } = yield* save(volume("us/B1", 2));
      return { change, follows: suggestions[0]?.show_so_far?.follows };
    })
  );
  assert.deepEqual(seen, { change: "changed", follows: true });
});
