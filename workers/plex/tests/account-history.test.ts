// The account's own watch history at plex.tv, where the person's plays come from on a server
// shared with them: one recorded answer per query the worker sends (view-state-sync, the user,
// GetWatchHistoryHub), so a change at Plex shows which one broke; an answer of another shape is a
// failure naming the query, never an empty history; and a look at a shared server keeps those
// plays. Against connect's stand-in; no Plex.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import { call, implement, serve } from "iii-effect";
import { test } from "vitest";
import { providerContracts, record, ServiceFailed } from "watching/contracts";
import type { Play } from "watching/contracts";

import { playOf, WATCH_HISTORY_QUERY } from "../src/account-history.ts";
import {
  checkPlays,
  listServers,
  ServiceRefused,
  UnexpectedAnswer,
} from "../src/contracts.ts";
import { makeFollower } from "../src/follow.ts";
import { functionsLive } from "../src/functions.ts";
import { externalIds } from "../src/plex.ts";
import { plexTv } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { watchingLive } from "../src/watching.ts";
import { reaching, SETTINGS } from "./servers.ts";
import type { Listed } from "./servers.ts";

const RENTED: Listed = {
  clientIdentifier: "rented0000000000000000000000000000000000",
  name: "Rented",
  owned: false,
  provides: "server",
};

const HOUR_MS = 3_600_000;

/** A moment some hours before the test runs: inside the 72 hours a look reads back. */
const hoursAgo = (hours: number) =>
  new Date(Date.now() - hours * HOUR_MS).toISOString();

const EPISODE_AT = hoursAgo(2);
const FILM_AT = hoursAgo(15);

/** GetWatchHistoryHub's answer as Plex Web gets it: a film, then an episode, newest first. */
const PAGE = {
  data: {
    user: {
      watchHistory: {
        nodes: [
          {
            date: EPISODE_AT,
            id: "activity-2",
            metadataItem: {
              grandparent: { title: "A Show" },
              id: "5d9c086fe9d5a1001f4d8e2a",
              index: 3,
              parent: { index: 2, title: "Season 2" },
              title: "Third",
              type: "EPISODE",
              year: 2024,
            },
          },
          {
            date: FILM_AT,
            id: "activity-1",
            metadataItem: {
              grandparent: null,
              id: "5d776be17a53e9001e732ab9",
              index: null,
              parent: null,
              title: "A Film",
              type: "MOVIE",
              year: 1999,
            },
          },
        ],
        pageInfo: { endCursor: "cursor-2", hasNextPage: false },
      },
    },
  },
};

/** plex.tv and community.plex.tv, as connect would answer for them. */
const plexTvAnswers =
  (consent: boolean, history: Answer["body"] = PAGE) =>
  (sent: Sent) => {
    if (
      sent.service === "plex-tv" &&
      sent.path === "/api/v2/user/view_state_sync"
    ) {
      return { body: { consent }, status: 200 };
    }
    if (sent.service === "plex-tv" && sent.path === "/api/v2/user") {
      return {
        body: { username: "someone", uuid: "person-uuid" },
        status: 200,
      };
    }
    if (sent.service === "plex-community" && sent.path === "/api") {
      return { body: history, status: 200 };
    }
    return { body: { errors: [{ message: "Not Found" }] }, status: 404 };
  };

const recorded: (Play & { readonly source?: string })[] = [];
const keeping = serve(
  implement(record, (play) =>
    Effect.sync(() => {
      recorded.push(play);
      return {
        change: "started" as const,
        event: {
          at: play.at,
          corrected: false,
          finished: true,
          id: `kept-${recorded.length}`,
          item: play.item,
          service: "plex",
          source: "import" as const,
          started_at: play.at,
        },
      };
    })
  )
);

/** The worker on a shared server, connect standing in for plex.tv as `answer` says. */
const onSharedServer = (
  answer: (sent: Sent) => { readonly status: number; readonly body: unknown }
) => {
  const { checkLive } = makeFollower();
  return withConnect(
    serve(...functionsLive, ...watchingLive, checkLive).pipe(
      Layer.provideMerge(keeping),
      Layer.provide(settings.of({ ...SETTINGS, catch_up_hours: 72 }))
    ),
    reaching(answer, [RENTED]),
    { service: plexTv.service }
  );
};

test("GetWatchHistoryHub is asked as Plex Web asks it, and its answer becomes finished plays of the account's own", async () => {
  recorded.length = 0;
  const { run, sent } = onSharedServer(plexTvAnswers(true));
  const result = await run(call(checkPlays, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const asked = sent.find(({ service }) => service === "plex-community");
  assert.equal(asked?.method, "POST");
  assert.equal(asked?.path, "/api");
  assert.deepEqual(asked?.body, {
    operationName: "GetWatchHistoryHub",
    query: WATCH_HISTORY_QUERY,
    variables: { first: 100, uuid: "person-uuid" },
  });
  const [episode, film] = recorded;
  assert.equal(episode?.key, "account-history:activity-2");
  assert.equal(episode?.finished, true);
  assert.equal(episode?.at, EPISODE_AT);
  assert.equal(episode?.item.id, "5d9c086fe9d5a1001f4d8e2a");
  assert.equal(episode?.item.kind, "episode");
  assert.deepEqual(episode?.item.show, {
    episode: 3,
    season: 2,
    title: "A Show",
  });
  assert.equal(film?.item.kind, "movie");
  assert.equal(film?.item.title, "A Film");
  assert.equal(film?.item.show, undefined);
});

test("an answer of another shape fails naming the query, never as an empty history; plex.tv's limit is a refusal to wait", async () => {
  const shifted = { data: { user: { watchHistory: { edges: [] } } } };
  const { run } = onSharedServer(plexTvAnswers(true, shifted));
  const changed = await run(call(checkPlays, {}));
  assert.ok(
    changed._tag === "Failure" && changed.failure instanceof UnexpectedAnswer,
    JSON.stringify(changed)
  );
  assert.match(changed.failure.reason, /GetWatchHistoryHub/u);
  const limited = {
    errors: [
      {
        extensions: { code: "RATE_LIMITED", retryAfter: 60 },
        message: "slow down",
      },
    ],
  };
  const waiting = onSharedServer(plexTvAnswers(true, limited));
  const slowed = await waiting.run(call(checkPlays, {}));
  assert.ok(
    slowed._tag === "Failure" && slowed.failure instanceof ServiceRefused,
    JSON.stringify(slowed)
  );
  assert.equal(slowed.failure.status, 429);
});

test("with watch state sync off, following says what to turn on, and reads no history", async () => {
  const { run, sent } = onSharedServer(plexTvAnswers(false));
  const result = await run(call(checkPlays, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused,
    JSON.stringify(result)
  );
  assert.match(result.failure.reason, /Sync My Watch State and Ratings/u);
  assert.equal(
    sent.some(({ service }) => service === "plex-community"),
    false
  );
  const listed = await run(call(listServers, { account: "history-d" }));
  assert.ok(listed._tag === "Success", JSON.stringify(listed));
  assert.equal(listed.success.watch_history.from, "account");
  assert.equal(listed.success.watch_history.synced, false);
  assert.match(
    listed.success.watch_history.note ?? "",
    /Sync My Watch State and Ratings.*"Rented"/u
  );
});

test("a look at a server shared with the account keeps the account's plays, and asks the server for nothing", async () => {
  recorded.length = 0;
  const { run, sent } = onSharedServer(plexTvAnswers(true));
  const result = await run(call(checkPlays, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.finished, 2);
  assert.equal(result.success.playing, 0);
  assert.deepEqual(
    recorded.map(({ key }) => key),
    ["account-history:activity-2", "account-history:activity-1"]
  );
  assert.ok(recorded.every(({ source }) => source === "import"));
  assert.equal(
    sent.some(({ target }) => target !== undefined),
    false
  );
});

test("a play of the account's history names Plex's own catalogue, as a server's copy of it does", () => {
  const id = "5d776be17a53e9001e732ab9";
  const { item } = playOf({
    date: "2026-12-20T20:00:00.000Z",
    id: "h1",
    metadataItem: { id, title: "Night Trains", type: "MOVIE" },
  });
  assert.equal(item.external_ids?.plex, id);
  assert.deepEqual(externalIds({ guid: `plex://movie/${id}` }), { plex: id });
});

test("an id only one server knows is no catalogue's", () => {
  assert.deepEqual(
    externalIds({ Guid: [{ id: "imdb://tt0000001" }], guid: "local://8" }),
    { imdb: "tt0000001" }
  );
});

const asked = Schema.decodeUnknownSync(
  Schema.Struct({
    variables: Schema.Struct({
      after: Schema.optionalKey(Schema.String),
      first: Schema.Int,
    }),
  })
);

/** The account's history a page at a time, as plex.tv gives it: what `after` and `first` ask for. */
const paged = (count: number) => (sent: Sent) => {
  if (sent.service !== "plex-community") {
    return plexTvAnswers(true)(sent);
  }
  const { variables } = asked(sent.body);
  const from = Number(variables.after ?? 0);
  const to = Math.min(count, from + variables.first);
  const [film] = PAGE.data.user.watchHistory.nodes.slice(1);
  return {
    body: {
      data: {
        user: {
          watchHistory: {
            nodes: Array.from({ length: to - from }, (_, index) => ({
              ...film,
              date: hoursAgo(from + index + 1),
              id: `activity-${from + index + 1}`,
            })),
            pageInfo: { endCursor: String(to), hasNextPage: to < count },
          },
        },
      },
    },
    status: 200,
  };
};

const { history } = providerContracts("plex");

test("an import on a shared server reads the account's own history page by page, back to since, under the follower's keys", async () => {
  const { run, sent } = onSharedServer(paged(9));
  const input = { account: "import-a", limit: 3, since: hoursAgo(5.5) };
  const first = await run(call(history, input));
  assert.ok(first._tag === "Success", JSON.stringify(first));
  assert.deepEqual(
    first.success.plays.map(({ finished, key }) => `${key} ${finished}`),
    [1, 2, 3].map((entry) => `account-history:activity-${entry} true`)
  );
  assert.equal(first.success.account, "import-a");
  assert.equal(first.success.next_cursor, "3");
  const second = await run(call(history, { ...input, cursor: "3" }));
  assert.ok(second._tag === "Success", JSON.stringify(second));
  assert.deepEqual(
    second.success.plays.map(({ key }) => key),
    ["account-history:activity-4", "account-history:activity-5"]
  );
  assert.equal(second.success.next_cursor, null);
  assert.equal(
    sent.some(({ target }) => target !== undefined),
    false
  );
  const whole = await run(
    call(history, { account: "import-a", cursor: "6", limit: 200 })
  );
  assert.ok(whole._tag === "Success", JSON.stringify(whole));
  assert.equal(whole.success.plays.length, 3);
  assert.equal(whole.success.next_cursor, null);
});

/** plex.tv's answer with one film at each of these dates, and more to come. */
const filmsAt = (
  dates: readonly string[],
  endCursor: string | null = "next"
) => {
  const [, film] = PAGE.data.user.watchHistory.nodes;
  return {
    data: {
      user: {
        watchHistory: {
          nodes: dates.map((date, index) => ({
            ...film,
            date,
            id: `activity-${index + 1}`,
          })),
          pageInfo: { endCursor, hasNextPage: true },
        },
      },
    },
  };
};

/** Both readers of the history fail on this answer, naming the query. */
const bothFailOn = async (account: string, answer: Answer["body"]) => {
  const { run } = onSharedServer(plexTvAnswers(true, answer));
  const imported = await run(call(history, { account }));
  assert.ok(
    imported._tag === "Failure" && imported.failure instanceof ServiceFailed,
    JSON.stringify(imported)
  );
  assert.match(imported.failure.reason, /GetWatchHistoryHub/u);
  const looked = await run(call(checkPlays, {}));
  assert.ok(
    looked._tag === "Failure" && looked.failure instanceof UnexpectedAnswer,
    JSON.stringify(looked)
  );
  return imported.failure.reason;
};

test("a date that does not read fails the look and the import, never as the end of the history", async () => {
  await bothFailOn("import-c", filmsAt([hoursAgo(1), "1766600000"]));
});

test("a history that goes on without saying where fails, never as its end", async () => {
  await bothFailOn("import-f", filmsAt([hoursAgo(1)], null));
});

test("a query plex.tv refuses fails without plex.tv's own words", async () => {
  const reason = await bothFailOn("import-d", {
    errors: [{ message: "no history for person-uuid" }],
  });
  assert.doesNotMatch(reason, /person-uuid/u);
});

test("one play out of order is left out and does not end the reading", async () => {
  const dates = [hoursAgo(1), hoursAgo(90), hoursAgo(2)];
  const { run } = onSharedServer(plexTvAnswers(true, filmsAt(dates)));
  const result = await run(
    call(history, { account: "import-e", since: hoursAgo(50) })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    result.success.plays.map(({ key }) => key),
    ["account-history:activity-1", "account-history:activity-3"]
  );
  assert.equal(result.success.next_cursor, "next");
});

test("an import while watch state sync is off is refused with what to turn on, never an empty history", async () => {
  const { run, sent } = onSharedServer(plexTvAnswers(false));
  // Also when it was switched off after the first page.
  const results = await Promise.all(
    [{}, { cursor: "3" }].map(
      async (input) =>
        await run(call(history, { account: "import-b", ...input }))
    )
  );
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof ServiceFailed,
      JSON.stringify(result)
    );
    assert.match(result.failure.reason, /Sync My Watch State and Ratings/u);
  }
  assert.equal(
    sent.some(({ service }) => service === "plex-community"),
    false
  );
});
