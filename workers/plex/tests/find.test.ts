// Whether the server has a thing: looked up by Plex's own id and compared whole, else searched by
// title and taken only for the same id; finding nothing says where it looked and how.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import { Layer } from "effect";
import { call, serve } from "iii-effect";
import { test } from "vitest";
import { NotPossible } from "watching/backend";
import type { Item } from "watching/backend";

import { watchingFind } from "../src/contracts.ts";
import { findLive } from "../src/find.ts";
import type { Metadata } from "../src/plex.ts";
import { plexTv } from "../src/service.ts";
import { HOME, onServer, reaching, testSettings } from "./servers.ts";

const ID = "5d7768244de0ee001fcc7fed";
const GUID = `plex://movie/${ID}`;
const row = (more: Partial<Metadata> = {}): Metadata => ({
  Guid: [{ id: "imdb://tt0000007" }],
  addedAt: 1_765_000_000,
  guid: GUID,
  originallyAvailableAt: "1999-03-31",
  ratingKey: "7",
  title: "The Night Train",
  type: "movie",
  ...more,
});
const WANTED: Item = {
  external_ids: { imdb: "tt0000007", plex: ID },
  id: ID,
  kind: "movie",
  plays_in: "a watchlist",
  service: "plex",
  title: "The Night Train",
  url: "https://example.com/7",
};

interface Server {
  readonly account?: string;
  readonly byGuid?: readonly Metadata[];
  readonly byTitle?: readonly Metadata[];
  readonly moreByTitle?: boolean | number;
  readonly totalSize?: number;
  readonly servers?: Parameters<typeof reaching>[1];
}

const look = async (
  {
    account = "own",
    byGuid = [],
    byTitle = [],
    moreByTitle,
    servers,
    totalSize = byGuid.length,
  }: Server,
  item: Item = WANTED
) => {
  const routes = {
    "/hubs/search": {
      MediaContainer: {
        Hub: [
          {
            Metadata: byTitle,
            ...(moreByTitle !== undefined && { more: moreByTitle }),
          },
        ],
      },
    },
    "/library/all": { MediaContainer: { Metadata: byGuid, totalSize } },
  };
  const { run, sent } = withConnect(
    serve(findLive).pipe(Layer.provide(testSettings)),
    reaching(
      ({ path }: Sent) => ({
        body:
          Object.entries(routes).find(([route]) => route === path)?.[1] ?? {},
        status: 200,
      }),
      servers
    ),
    { service: plexTv.service }
  );
  const result = await run(call(watchingFind, { account, item }));
  return { asked: onServer(sent), result };
};

const found = async (...given: Parameters<typeof look>) => {
  const { asked, result } = await look(...given);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { items, looked_in: lookedIn, looked_up: lookedUp } = result.success;
  return {
    asked,
    ids: items.map(({ id }) => id),
    items,
    lookedIn,
    lookedUp,
    more: result.success.more,
  };
};

test("Plex's id finds it at once, with the day it came out beside the day it was added", async () => {
  const { asked, ids, items } = await found({ byGuid: [row()] });
  assert.deepEqual(ids, ["7"]);
  assert.equal(items[0]?.released_at, "1999-03-31T00:00:00.000Z");
  assert.equal(
    items[0]?.published_at,
    new Date(1_765_000_000_000).toISOString()
  );
  assert.deepEqual(
    asked.map(({ path, query }) => [path, query?.guid, query?.type]),
    [["/library/all", GUID, "1"]]
  );
});

test("a short id lookup is reported even when a title search follows it", async () => {
  const hit = await found({ byGuid: [row()], totalSize: 2 });
  assert.deepEqual([hit.ids, hit.more], [["7"], true]);
  const miss = await found({
    byGuid: [row({ guid: `${GUID}0`, Guid: [] })],
    totalSize: 2,
  });
  assert.deepEqual([miss.ids, miss.more], [[], true]);
  const complete = await found({
    byGuid: [row({ guid: `${GUID}0`, Guid: [] })],
  });
  assert.equal(complete.more, undefined);
});

test("only a full or cut group of the kind sought can hide another copy", async () => {
  const wanted = { ...WANTED, external_ids: { imdb: "tt0000007" } };
  const group = Array.from({ length: 50 }, (_, index) =>
    row({ Guid: [], ratingKey: String(index + 1) })
  );
  const full = await found({ byTitle: group }, wanted);
  assert.deepEqual([full.ids, full.more], [[], true]);
  const short = await found({ byTitle: group.slice(1) }, wanted);
  assert.equal(short.more, undefined);
  const shows = await found(
    { byTitle: group.map((each) => ({ ...each, type: "show" })) },
    wanted
  );
  assert.equal(shows.more, undefined);
});

for (const [moreByTitle, more] of [
  [true, true],
  [1, true],
  [false, undefined],
  [0, undefined],
] as const) {
  test(`a short group with more ${String(moreByTitle)} from Plex`, async () => {
    const byTitle = Array.from({ length: 20 }, (_, index) =>
      row({ Guid: [], ratingKey: String(index + 1) })
    );
    const cut = await found(
      { byTitle, moreByTitle },
      { ...WANTED, external_ids: { imdb: "tt0000007" } }
    );
    assert.deepEqual([cut.ids, cut.more], [[], more]);
  });
}

test("a longer id that only begins the same is another film", async () => {
  const other = row({
    Guid: [{ id: "imdb://tt0000008" }],
    guid: `${GUID}0`,
  });
  const { ids } = await found({ byGuid: [other] });
  assert.deepEqual(ids, []);
});

test("finding nothing says where it looked and how, and names the servers it did not look through", async () => {
  const one = await found({});
  assert.deepEqual(
    [one.ids, one.lookedUp, one.lookedIn],
    [[], true, 'the Plex server "Home"']
  );
  const friend = {
    clientIdentifier: "def456machine",
    name: "Friend",
    owned: false,
    provides: "server",
  };
  const several = await found({
    // The servers an account reaches are kept for a minute, by its name.
    account: "several",
    servers: [HOME, friend],
  });
  assert.equal(
    several.lookedIn,
    'the Plex server "Home"; this account also reaches "Friend", not looked through'
  );
});

test("an episode is found by its own id, and never for having its show's", async () => {
  const episode = row({
    Guid: [{ id: "tvdb://77" }],
    grandparentTitle: "Harbour Nine",
    guid: `plex://episode/${ID}`,
    index: 1,
    parentIndex: 1,
    title: "Pilot",
    type: "episode",
  });
  const wanted: Item = { ...WANTED, kind: "episode", title: "Pilot" };
  const { asked, items } = await found({ byGuid: [episode] }, wanted);
  assert.deepEqual(
    [asked[0]?.query?.guid, asked[0]?.query?.type],
    [`plex://episode/${ID}`, "4"]
  );
  assert.deepEqual(items[0]?.show, {
    episode: 1,
    season: 1,
    title: "Harbour Nine",
  });
  const showId = "5d7768244de0ee001fcc7fff";
  const byShow = await found(
    { byTitle: [episode] },
    { ...wanted, external_ids: { plex: showId } }
  );
  assert.deepEqual(byShow.ids, []);
});

test("known only by another catalogue, it is searched by title and taken for the id alone", async () => {
  const wanted = { ...WANTED, external_ids: { imdb: "tt0000007" } };
  const remake = row({ Guid: [{ id: "imdb://tt0000008" }], ratingKey: "8" });
  const both = await found({ byTitle: [remake, row()] }, wanted);
  assert.deepEqual([both.lookedUp, both.ids], [false, ["7"]]);
  const none = await found({ byTitle: [remake] }, wanted);
  assert.deepEqual([none.lookedUp, none.ids], [false, []]);
});

test("a film of the server that no catalogue knows is found by its own number and title", async () => {
  const own = row({ Guid: [], guid: "local://7" });
  const wanted: Item = { ...WANTED, external_ids: {}, id: "7" };
  const same = await found({ byTitle: [own] }, wanted);
  assert.deepEqual(same.ids, ["7"]);
  const renumbered = await found(
    { byTitle: [own] },
    { ...wanted, title: "Another Film" }
  );
  assert.deepEqual(renumbered.ids, []);
  // The same number and title on another server, where a catalogue says that it is a remake.
  const remake = row({ Guid: [{ id: "imdb://tt0000008" }] });
  const elsewhere = await found({ byTitle: [remake] }, wanted);
  assert.deepEqual(elsewhere.ids, []);
});

test("a kind no catalogue of films names is refused, and the server is not asked", async () => {
  const { asked, result } = await look({}, { ...WANTED, kind: "audiobook" });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotPossible,
    JSON.stringify(result)
  );
  assert.deepEqual(asked, []);
});
