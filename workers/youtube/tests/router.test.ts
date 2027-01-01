// YouTube behind the watching layer: the layer's router on a test worker, with this worker's
// providers served beside it and connect standing in, answering as YouTube would. What a caller
// of watching::… sees from YouTube.
import assert from "node:assert/strict";

import { getAccount, listAccounts, request } from "connect/contracts";
import { Effect } from "effect";
import { call, implement } from "iii-effect";
import { test } from "vitest";
import {
  addToList,
  listListItems,
  listLists,
  listReleases,
  listServices,
  NotOffered,
  NotPossible,
  setWatched,
} from "watching/contracts";
import { withWatching } from "watching/testing";

import { settings } from "../src/settings.ts";
import { providers } from "../src/watching.ts";
import {
  accountRow,
  entry,
  page,
  playlist,
  SETTINGS,
  subscription,
  video,
} from "./fixtures.ts";

const sent: { path: string; service: string }[] = [];

const answer = (
  path: string,
  query: Readonly<Record<string, string>> | undefined
) => {
  switch (path.replace("/youtube/v3/", "")) {
    case "playlists": {
      return page([playlist("PL1")]);
    }
    case "subscriptions": {
      return page([subscription("UCa")]);
    }
    case "channels": {
      return page([
        { contentDetails: { relatedPlaylists: { uploads: "UUa" } }, id: "UCa" },
      ]);
    }
    case "playlistItems": {
      return page([entry("e1", "v1", "2026-12-10T09:00:00Z")]);
    }
    case "videos": {
      return page([video(query?.id?.split(",")[0] ?? "v1")]);
    }
    default: {
      return {};
    }
  }
};

// connect::request and connect::accounts::get as connect would answer them.
const connect = [
  implement(listAccounts, () =>
    Effect.succeed({ accounts: [accountRow("work", { default: true })] })
  ),
  implement(request, (input) =>
    Effect.sync(() => {
      sent.push({ path: input.path, service: input.service });
      return {
        account: input.account ?? "work",
        body: answer(input.path, input.query),
        content_type: "application/json",
        headers: {},
        labels: [],
        status: 200,
      };
    })
  ),
  implement(getAccount, (input) =>
    Effect.succeed({
      account: input.account ?? "work",
      connected_at: "2026-01-01T00:00:00.000Z",
      default: true,
      identity: { id: "1", name: "someone@example.com" },
      labels: [],
      scopes: [],
      service: input.service,
      services: [input.service],
      sign_in_url: `http://127.0.0.1:3111/connect/start?service=${input.service}`,
      status: "connected" as const,
    })
  ),
];

// The layer knows nothing of this worker's settings: they come as the providers' own layer.
const { run } = withWatching(
  [...providers, ...connect],
  {},
  settings.of(SETTINGS)
);

test("the layer finds every YouTube operation by id", async () => {
  const result = await run(call(listServices, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.services, [
    {
      operations: [
        "accounts::list",
        "history::list",
        "list-items::add",
        "list-items::list",
        "list-items::remove",
        "lists::list",
        "progress::get",
        "progress::set",
        "releases::list",
        "subscriptions::list",
        "watched::set",
      ],
      service: "youtube",
      version: 1,
    },
  ]);
});

test("watching::lists::list answers YouTube's lists with no problems", async () => {
  const result = await run(call(listLists, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    result.success.lists.map(({ id }) => id),
    ["LL", "WL", "PL1"]
  );
  assert.deepEqual(result.success.problems, []);
});

test("watching::list-items::list and releases::list come back in the layer's shapes", async () => {
  const items = await run(
    call(listListItems, { list: "PL1", service: "youtube" })
  );
  assert.ok(items._tag === "Success", JSON.stringify(items));
  assert.equal(
    items.success.entries[0]?.item.url,
    "https://www.youtube.com/watch?v=v1"
  );
  const releases = await run(
    call(listReleases, { services: ["youtube"], since: "2026-12-01T00:00:00Z" })
  );
  assert.ok(releases._tag === "Success", JSON.stringify(releases));
  assert.deepEqual(
    releases.success.items.map(({ id }) => id),
    ["v1"]
  );
  assert.deepEqual(releases.success.problems, []);
});

test("adding to Watch later reaches the caller as NotOffered naming the route", async () => {
  const result = await run(
    call(addToList, { item_id: "v1", list: "WL", service: "youtube" })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof NotOffered);
  assert.match(result.failure.route, /signed-in web sessions/u);
});

test("marking watched reaches the caller as NotPossible", async () => {
  const result = await run(
    call(setWatched, { item_id: "v1", service: "youtube", watched: true })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof NotPossible);
  assert.match(result.failure.reason, /no such switch/u);
});

test("the layer's reads go through the read-only service only", () => {
  assert.ok(sent.length > 0);
  assert.ok(sent.every(({ service }) => service === "youtube"));
});
