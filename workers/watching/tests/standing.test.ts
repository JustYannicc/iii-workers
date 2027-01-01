// Where a thing stands: out or not, who has it and where it was asked for are three answers, and a
// service that could not look is never taken for one that does not have it.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call, implement } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  getAvailability,
  listRequests,
  playNext,
  providerContracts,
  recordRequest,
  saveForLater,
  ServiceFailed,
  versionLive,
  withdrawRequest,
} from "../src/contracts.ts";
import type { Item } from "../src/contracts.ts";
import { withWatching } from "../src/testing.ts";

const film = (service: string, id: string, more: Partial<Item> = {}): Item => ({
  external_ids: { imdb: "tt0000007" },
  id,
  kind: "movie",
  plays_in: service,
  service,
  title: "The Night Train",
  url: `https://example.com/${id}`,
  ...more,
});
const WANTED = film("catalogue", "w");

/** A service that finds what is given, by an id it knows unless said otherwise. */
const shelf = (service: string, items: readonly Item[], isLookedUp = true) => [
  versionLive(service),
  implement(providerContracts(service).find, ({ account = "own" }) =>
    Effect.succeed({
      account,
      items,
      looked_in: `the ${service}`,
      looked_up: isLookedUp,
    })
  ),
];

const answer = async <A, E>(
  { run }: ReturnType<typeof withWatching>,
  effect: Effect.Effect<A, E, IIIWorker>
) => {
  const result = await run(effect);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};
const standing = async (
  services: Parameters<typeof withWatching>[0],
  item: Item = WANTED
) => await answer(withWatching(services), call(getAvailability, { item }));

test("a service that has it, two that did not find it and how they looked, and one that failed are told apart", async () => {
  const found = await standing([
    ...shelf("attic", [film("attic", "7")]),
    ...shelf("barn", []),
    ...shelf("cellar", [], false),
    versionLive("dock"),
    implement(providerContracts("dock").find, () =>
      Effect.fail(
        new ServiceFailed({
          code: "unavailable",
          reason: "The dock is closed.",
          service: "dock",
        })
      )
    ),
  ]);
  assert.deepEqual(
    found.here.map(({ account, id, service }) => [service, account, id]),
    [["attic", "own", "7"]]
  );
  assert.deepEqual(found.not_found, [
    {
      account: "own",
      looked_in: "the barn",
      looked_up: true,
      service: "barn",
    },
    {
      account: "own",
      looked_in: "the cellar",
      looked_up: false,
      service: "cellar",
    },
  ]);
  assert.deepEqual(
    found.problems.map(({ code, service }) => `${service}: ${code}`).toSorted(),
    ["dock: unavailable"]
  );
});

test("a search that stopped early says so on that account alone", async () => {
  const found = await standing([
    ...shelf("attic", []),
    versionLive("barn"),
    implement(providerContracts("barn").find, () =>
      Effect.succeed({
        account: "own",
        items: [],
        looked_in: "the barn",
        looked_up: false,
        more: true as const,
      })
    ),
  ]);
  assert.deepEqual(
    found.not_found.map(({ service, more }) => [service, more]),
    [
      ["attic", undefined],
      ["barn", true],
    ]
  );
});

test("what a service found counts only when it shares an exact id, whatever it is called", async () => {
  const remake = film("attic", "8", { external_ids: { imdb: "tt0000008" } });
  const found = await standing(shelf("attic", [remake]));
  assert.deepEqual(found.here, []);
  assert.deepEqual(found.not_found, []);
  assert.deepEqual(
    found.problems.map(({ code }) => code),
    ["not_certain"]
  );
});

/** Whether it is out, asked of an item with these fields, and of a service that has it with those. */
const release = async (more: Partial<Item>, shelved?: Partial<Item>) => {
  const services =
    shelved === undefined ? [] : shelf("attic", [film("attic", "7", shelved)]);
  const found = await standing(services, { ...WANTED, ...more });
  return found.release;
};

test("the day it comes out is not the day it was added, and neither is guessed", async () => {
  const past = "2001-01-01T00:00:00.000Z";
  const future = "2099-01-01T00:00:00.000Z";
  assert.deepEqual(await release({}), { state: "unknown" });
  assert.deepEqual(await release({ released_at: future }), {
    at: future,
    state: "scheduled",
  });
  assert.deepEqual(await release({ released_at: past }), {
    at: past,
    state: "released",
  });
  // Added long ago says that it is out, and not when it came out.
  assert.deepEqual(await release({ published_at: past }), {
    state: "released",
  });
  assert.deepEqual(await release({ published_at: future }), {
    at: future,
    state: "scheduled",
  });
  assert.deepEqual(await release({}, {}), { state: "released" });
  assert.deepEqual(await release({}, { released_at: past }), {
    at: past,
    state: "released",
  });
});

test("a request is one line for a thing and a place, kept when withdrawn, and says nothing of who has it", async () => {
  const here = withWatching(shelf("attic", [film("attic", "7")]));
  const result = await answer(
    here,
    Effect.gen(function* asking() {
      const where = "The club's server";
      const first = yield* call(recordRequest, {
        asked_at: "2026-12-01T10:00:00Z",
        item: WANTED,
        note: "in the original",
        where,
      });
      // The same film as another service gives it, asked for at the same place.
      const again = yield* call(recordRequest, {
        item: film("attic", "7"),
        where,
      });
      const elsewhere = yield* call(recordRequest, {
        item: WANTED,
        where: "The library",
      });
      const open = yield* call(getAvailability, { item: WANTED });
      const other = yield* call(getAvailability, {
        item: film("catalogue", "o", { external_ids: { imdb: "tt0000008" } }),
      });
      const gone = yield* call(withdrawRequest, { id: first.request.id });
      const twice = yield* call(withdrawRequest, { id: first.request.id });
      const left = yield* call(listRequests, {});
      const withdrawn = yield* call(listRequests, { state: "withdrawn" });
      const back = yield* call(recordRequest, { item: WANTED, where });
      return {
        again,
        back,
        elsewhere,
        first,
        gone,
        left,
        open,
        other,
        twice,
        withdrawn,
      };
    })
  );
  assert.equal(result.first.change, "recorded");
  assert.equal(result.again.change, "changed");
  assert.equal(result.again.request.id, result.first.request.id);
  assert.equal(result.again.request.note, "in the original");
  assert.equal(result.again.request.asked_at, "2026-12-01T10:00:00Z");
  assert.notEqual(result.elsewhere.request.id, result.first.request.id);
  assert.deepEqual(
    result.open.requests.map(({ where }) => where),
    ["The library", "The club's server"]
  );
  assert.equal(result.open.here.length, 1);
  assert.deepEqual(result.other.requests, []);
  assert.deepEqual(
    [result.gone.was_open, result.twice.was_open],
    [true, false]
  );
  assert.deepEqual(
    result.left.requests.map(({ where }) => where),
    ["The library"]
  );
  assert.equal(result.withdrawn.total, 1);
  assert.equal(result.back.change, "recorded");
  assert.equal(result.back.request.id, result.first.request.id);
  // Asked for anew: neither the day nor the words of the time before.
  assert.equal(result.back.request.note, undefined);
  assert.notEqual(result.back.request.asked_at, "2026-12-01T10:00:00Z");
});

test("the same request again changes nothing", async () => {
  const changes = await answer(
    withWatching(),
    Effect.gen(function* twice() {
      const asked = { item: WANTED, where: "The library" };
      const { change } = yield* call(recordRequest, asked);
      return [change, (yield* call(recordRequest, asked)).change];
    })
  );
  assert.deepEqual(changes, ["recorded", "unchanged"]);
});

test("a thing already added plays next though its own day is to come", async () => {
  const [added, waits] = [
    film("attic", "1", {
      external_ids: { imdb: "tt0000001" },
      published_at: "2001-01-01T00:00:00Z",
      released_at: "2099-01-01T00:00:00Z",
    }),
    film("attic", "2", {
      external_ids: { imdb: "tt0000002" },
      released_at: "2099-01-01T00:00:00Z",
    }),
  ];
  const next = await answer(
    withWatching(),
    Effect.gen(function* choosing() {
      yield* call(saveForLater, { item: added, place: 1 });
      yield* call(saveForLater, { item: waits, place: 2 });
      return yield* call(playNext, {});
    })
  );
  assert.deepEqual(
    next.suggestions.map(({ item, not_out: notOut }) => [item.id, notOut]),
    [
      ["1", undefined],
      ["2", true],
    ]
  );
});

test("an upcoming stream is not out for having been announced", async () => {
  const announced = {
    kind: "stream" as const,
    published_at: "2001-01-01T00:00:00Z",
  };
  assert.deepEqual(await release(announced), { state: "unknown" });
  assert.deepEqual(await release({ ...announced, live: true }), {
    state: "released",
  });
});

/** The film as a service that knows these ids gives it. */
const by = (ids: Readonly<Record<string, string>>) =>
  film("catalogue", Object.keys(ids).join("-"), { external_ids: ids });

test("a request keeps every id the thing ever had, and two lines of one thing become one", async () => {
  const where = "The library";
  const imdb = { imdb: "tt0000007" };
  const tmdb = { tmdb: "7" };
  const both = { ...imdb, ...tmdb };
  for (const order of [
    [both, tmdb],
    [imdb, tmdb, both],
    [tmdb, imdb, both],
  ]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one order after the other
    const { left, open } = await answer(
      withWatching(),
      Effect.gen(function* asking() {
        let id = "";
        for (const ids of order) {
          const { request } = yield* call(recordRequest, {
            item: by(ids),
            where,
          });
          ({ id } = request);
        }
        const found = yield* call(getAvailability, { item: by(imdb) });
        yield* call(withdrawRequest, { id });
        const after = yield* call(getAvailability, { item: by(both) });
        return { left: after.requests, open: found.requests };
      })
    );
    assert.equal(open.length, 1);
    assert.deepEqual(left, []);
  }
});

test("a request is found by an id only the service that has the thing knows", async () => {
  const both = { imdb: "tt0000007", tmdb: "7" };
  const { requests } = await answer(
    withWatching(shelf("attic", [film("attic", "7", { external_ids: both })])),
    Effect.gen(function* asking() {
      yield* call(recordRequest, {
        item: film("other", "t", { external_ids: { tmdb: "7" } }),
        where: "The library",
      });
      return yield* call(getAvailability, { item: WANTED });
    })
  );
  assert.equal(requests.length, 1);
});

test("asking twice at once keeps one line, and the accounts named are the ones looked in", async () => {
  const { found, total } = await answer(
    withWatching(shelf("attic", [])),
    Effect.gen(function* atOnce() {
      const asked = { item: WANTED, where: "The library" };
      yield* Effect.all(
        [call(recordRequest, asked), call(recordRequest, asked)],
        { concurrency: "unbounded" }
      );
      const accounts = { attic: ["home", "parents"] };
      return {
        found: yield* call(getAvailability, { accounts, item: WANTED }),
        total: (yield* call(listRequests, {})).total,
      };
    })
  );
  assert.equal(total, 1);
  assert.deepEqual(
    found.not_found.map(({ account }) => account),
    ["home", "parents"]
  );
});

test("lines that become one keep the first day and everything said", async () => {
  const where = "The library";
  const { requests } = await answer(
    withWatching(),
    Effect.gen(function* asking() {
      yield* call(recordRequest, {
        asked_at: "2026-01-05T23:30:00-02:00",
        item: by({ imdb: "tt0000007" }),
        note: "in German",
        where,
      });
      yield* call(recordRequest, {
        asked_at: "2026-01-06T01:00:00Z",
        item: by({ tmdb: "7" }),
        note: "with subtitles",
        where,
      });
      yield* call(recordRequest, {
        item: by({ imdb: "tt0000007", tmdb: "7" }),
        where,
      });
      return yield* call(listRequests, {});
    })
  );
  assert.deepEqual(
    requests.map(({ asked_at: at, note }) => [at, note]),
    [["2026-01-06T01:00:00Z", "with subtitles; in German"]]
  );
});

test("another film that was given the same id by its server leaves the first one's request alone", async () => {
  const where = "The library";
  const first = film("attic", "7", {
    external_ids: { imdb: "tt0000001", tmdb: "1" },
    title: "First",
  });
  const second = film("attic", "7", {
    external_ids: { imdb: "tt0000002" },
    title: "Second",
  });
  const { found, listed } = await answer(
    withWatching(),
    Effect.gen(function* asking() {
      yield* call(recordRequest, { item: first, note: "for First", where });
      const before = yield* call(getAvailability, { item: second });
      yield* call(recordRequest, { item: second, where });
      return { found: before, listed: yield* call(listRequests, {}) };
    })
  );
  assert.deepEqual(found.requests, []);
  assert.deepEqual(
    listed.requests
      .toSorted((a, b) => a.item.title.localeCompare(b.item.title))
      .map(({ item, note }) => [item.title, item.external_ids, note]),
    [
      ["First", first.external_ids, "for First"],
      ["Second", second.external_ids, undefined],
    ]
  );
});

/** What one server gives the number 7 to. */
const named = (title: string, ids: Readonly<Record<string, string>>) =>
  film("attic", "7", { external_ids: ids, title });

test("one id for two films keeps two requests, also when no catalogue knows both", async () => {
  const where = "The library";
  const { requests } = await answer(
    withWatching(),
    Effect.gen(function* asking() {
      for (const item of [
        named("First", { imdb: "tt0000001" }),
        named("Second", { tmdb: "2" }),
        named("Second", {}),
      ]) {
        yield* call(recordRequest, { item, where });
      }
      return yield* call(listRequests, {});
    })
  );
  assert.deepEqual(
    requests
      .toSorted((a, b) => a.item.title.localeCompare(b.item.title))
      .map(({ item }) => [item.title, item.external_ids]),
    [
      ["First", { imdb: "tt0000001" }],
      ["Second", { tmdb: "2" }],
    ]
  );
});
