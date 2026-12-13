// Where each function whose path is a template sends its requests, as connect fills the template:
// the exact method, path and query of every request a call makes (the server's id first where a
// link needs it, the item read before it is changed), through connect's stand-in.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import type { Effect } from "effect";
import { call, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { GateStandIn } from "person-approval/testing";
import { test } from "vitest";
import { providerContracts } from "watching/backend";

import {
  addToCollection,
  deletePlaylist,
  getItem,
  listCollectionItems,
  listCollections,
  listLibraryItems,
  rateItem,
  removeFromCollection,
  renamePlaylist,
} from "../src/contracts.ts";
import { getItemLive, listLibraryItemsLive } from "../src/functions.ts";
import { libraryLive } from "../src/library.ts";
import {
  addToListLive,
  listItemsLive,
  removeFromListLive,
} from "../src/lists.ts";
import { server } from "../src/service.ts";
import { progressLive } from "../src/watching.ts";

const plex = providerContracts("plex");
const MACHINE = "abc123machine";
const SESSION = "s_1";
const RATING = {
  account: "home",
  id: "101",
  rating: 8,
  title: "A Film",
  year: 1999,
};

const film = {
  guid: "plex://movie/5d776be17a53e9001e732ab9",
  ratingKey: "101",
  title: "A Film",
  type: "movie",
  year: 1999,
};

/** The server by path: a film (101), a show (300) and playlist 900 holding the film once. */
const routes = new Map([
  ["/", { MediaContainer: { machineIdentifier: MACHINE } }],
  ["/library/metadata/101", { MediaContainer: { Metadata: [film] } }],
  [
    "/library/metadata/300",
    {
      MediaContainer: {
        Metadata: [{ ratingKey: "300", title: "A Show", type: "show" }],
      },
    },
  ],
  [
    "/playlists/900/items",
    {
      MediaContainer: {
        Metadata: [
          { playlistItemID: 5501, ratingKey: "101", title: "A Film" },
          { playlistItemID: 5502, ratingKey: "202", title: "Third" },
        ],
      },
    },
  ],
]);

const answers = (sent: Sent) => ({
  body:
    sent.service === server.id
      ? (routes.get(sent.path) ?? { MediaContainer: {} })
      : {},
  status: 200,
});

// Plex's ids are digits, or letters and digits for an item a watching list names (plexId), so
// nothing in them needs encoding; a playlist's title goes in the query.
const cases: readonly (readonly [
  string,
  Effect.Effect<unknown, unknown, IIIWorker>,
  readonly string[],
])[] = [
  [
    "listing a library's items",
    call(listLibraryItems, { library: "2" }),
    [
      "GET /",
      "GET /library/sections/2/all?X-Plex-Container-Size=50&X-Plex-Container-Start=0&includeGuids=1",
    ],
  ],
  [
    "listing a library's unwatched items from a cursor",
    call(listLibraryItems, {
      cursor: "50",
      library: "2",
      limit: 25,
      unwatched: true,
    }),
    [
      "GET /",
      "GET /library/sections/2/all?X-Plex-Container-Size=25&X-Plex-Container-Start=50&includeGuids=1&unwatched=1",
    ],
  ],
  [
    "getting a film",
    call(getItem, { id: "101" }),
    ["GET /", "GET /library/metadata/101?includeGuids=1"],
  ],
  [
    "getting a show and its seasons",
    call(getItem, { id: "300" }),
    [
      "GET /",
      "GET /library/metadata/300?includeGuids=1",
      "GET /library/metadata/300/children",
    ],
  ],
  [
    "rating an approved item",
    call(rateItem, RATING, { metadata: { __harness_session: SESSION } }),
    [
      "GET /library/metadata/101",
      "PUT /:/rate?identifier=com.plexapp.plugins.library&key=101&rating=8",
    ],
  ],
  [
    "renaming a playlist",
    call(renamePlaylist, { id: "900", title: "Q3 plan/draft +a@b" }),
    ["PUT /playlists/900?title=Q3+plan%2Fdraft+%2Ba%40b"],
  ],
  [
    "deleting a playlist",
    call(deletePlaylist, { id: "900" }),
    ["DELETE /playlists/900"],
  ],
  [
    "listing a library's collections",
    call(listCollections, { library: "2" }),
    ["GET /library/sections/2/collections"],
  ],
  [
    "listing a collection's items",
    call(listCollectionItems, { collection: "77" }),
    ["GET /", "GET /library/collections/77/children?includeGuids=1"],
  ],
  [
    "adding an item to a collection",
    call(addToCollection, { collection: "77", item_id: "101" }),
    [
      "GET /",
      "PUT /library/collections/77/items?uri=server%3A%2F%2Fabc123machine%2Fcom.plexapp.plugins.library%2Flibrary%2Fmetadata%2F101",
    ],
  ],
  [
    "removing an item from a collection",
    call(removeFromCollection, { collection: "77", item_id: "101" }),
    ["DELETE /library/collections/77/items/101"],
  ],
  [
    "listing a playlist's items",
    call(plex.listItems, { list: "playlist:900" }),
    [
      "GET /",
      "GET /playlists/900/items?X-Plex-Container-Size=50&X-Plex-Container-Start=0&includeGuids=1",
    ],
  ],
  [
    "listing On Deck",
    call(plex.listItems, { cursor: "10", limit: 5, list: "on-deck" }),
    [
      "GET /",
      "GET /library/onDeck?X-Plex-Container-Size=5&X-Plex-Container-Start=10&includeGuids=1",
    ],
  ],
  [
    "putting an item on a playlist",
    call(plex.addToList, { item_id: "101", list: "playlist:900" }),
    [
      "GET /",
      "PUT /playlists/900/items?uri=server%3A%2F%2Fabc123machine%2Fcom.plexapp.plugins.library%2Flibrary%2Fmetadata%2F101",
    ],
  ],
  [
    "taking an item off a playlist",
    call(plex.removeFromList, { item_id: "101", list: "playlist:900" }),
    ["GET /playlists/900/items", "DELETE /playlists/900/items/5501"],
  ],
  [
    "putting a server item on the watchlist",
    call(plex.addToList, { item_id: "101", list: "watchlist" }),
    [
      "GET /library/metadata/101",
      "PUT /actions/addToWatchlist?ratingKey=5d776be17a53e9001e732ab9",
    ],
  ],
  [
    "reading items' progress",
    call(plex.progress, { item_ids: ["101", "202"] }),
    ["GET /library/metadata/101", "GET /library/metadata/202"],
  ],
];

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const gate = new GateStandIn();
    gate.allow(rateItem, RATING, SESSION);
    const { run, sent } = withConnect(
      serve(
        listLibraryItemsLive,
        getItemLive,
        ...libraryLive,
        listItemsLive,
        addToListLive,
        removeFromListLive,
        progressLive,
        gate.consume
      ),
      answers,
      { caller: { worker: "harness" }, service: server.service }
    );
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
