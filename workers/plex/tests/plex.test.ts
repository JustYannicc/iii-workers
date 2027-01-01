// The Plex worker against a stand-in for connect and a stand-in Plex server built from Plex's
// documented answers: what it asks for, what it makes of the answer, and how plays reach the
// watch history. No engine, no connect, no Plex.
import assert from "node:assert/strict";

import {
  AccountNotFound,
  getAccount,
  request as connectRequest,
  ServiceUnavailable,
  SignInRequired,
} from "connect/contracts";
import { withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import { Clock, Effect, Layer, Predicate } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { call, CallFailed, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker, TestLayerOptions } from "iii-effect";
import { test } from "vitest";
import {
  HistoryUnavailable,
  providerContracts,
  record,
  ServiceFailed,
} from "watching/contracts";
import type { Play } from "watching/contracts";
import { untilSettled } from "watching/testing";

import { checkPlays, onPlay, searchItems } from "../src/contracts.ts";
import type { PlayEvent } from "../src/contracts.ts";
import { makeFollower } from "../src/follow.ts";
import { functionsLive } from "../src/functions.ts";
import { community, discover, metadata, plexTv } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { watchingLive } from "../src/watching.ts";
import { HOME, isListing, MACHINE, reaching } from "./servers.ts";

const plex = providerContracts("plex");

const film = {
  Guid: [{ id: "imdb://tt0000001" }, { id: "tmdb://42" }],
  addedAt: 1_765_400_000,
  duration: 6_000_000,
  guid: "plex://movie/5d776be17a53e9001e732ab9",
  librarySectionTitle: "Movies",
  ratingKey: "101",
  title: "A Film",
  type: "movie",
};
const episode = {
  duration: 1_800_000,
  grandparentTitle: "A Show",
  index: 3,
  parentIndex: 2,
  ratingKey: "202",
  title: "Third",
  type: "episode",
  viewOffset: 600_000,
};

/** A Plex server and Plex's Discover as connect would answer for them: `server` and `tv` by path. */
const plexAnswers =
  (routes: Record<string, unknown>, tv: Record<string, unknown> = {}) =>
  (sent: Sent) => {
    if (sent.service === "plex-discover") {
      return { body: tv[sent.path] ?? {}, status: 200 };
    }
    const body = routes[sent.path];
    return body === undefined
      ? { body: { errors: [{ message: "Not Found" }] }, status: 404 }
      : { body, status: 200 };
  };

const recorded: (Play & { readonly account?: string })[] = [];
const raised: PlayEvent[] = [];
// While true, the watch history refuses every play, as a database that is away would.
let historyDown = false;
const standIns = serve(
  implement(record, (play) =>
    historyDown
      ? Effect.fail(new HistoryUnavailable({ reason: "the database is away" }))
      : Effect.sync(() => {
          recorded.push(play);
          return {
            change: "started" as const,
            event: {
              at: play.at,
              corrected: false,
              finished: false,
              id: "x",
              item: play.item,
              service: "plex",
              source: "live" as const,
              started_at: play.at,
            },
          };
        })
  ),
  implement(onPlay, (event) =>
    Effect.sync(() => {
      raised.push(event);
      return event;
    })
  )
);

const worker = (users: readonly string[] = []) => {
  const { checkLive } = makeFollower();
  return serve(...functionsLive, ...watchingLive, checkLive).pipe(
    Layer.provideMerge(standIns),
    Layer.provide(
      settings.of({
        account: "",
        catch_up_hours: 24,
        poll_seconds: 0,
        server: "",
        users,
      })
    )
  );
};

/** The worker with connect standing in: plex.tv lists the person's own server, `answer` the rest. */
const standIn = (
  answer: Parameters<typeof withConnect>[1],
  users: readonly string[] = []
) =>
  withConnect(
    worker(users),
    Predicate.isFunction(answer) ? reaching(answer) : answer,
    { service: plexTv.service }
  );

test("connect takes every description of the suite: one sign-in by code at plex.tv, its servers discovered", () => {
  for (const one of [plexTv, discover, metadata, community]) {
    assert.doesNotThrow(() =>
      withConnect(worker(), { body: {}, status: 200 }, { service: one.service })
    );
  }
});

for (const [what, groups, more] of [
  ["exactly enough across groups", [[film], [episode]], false],
  ["one full group", [[film, episode]], true],
  [
    "a full group of songs",
    [
      [film],
      [episode],
      [
        { ratingKey: "1", type: "track" },
        { ratingKey: "2", type: "track" },
      ],
    ],
    false,
  ],
  [
    "a cut across groups",
    [[film], [episode], [{ type: "show", ratingKey: "303" }]],
    true,
  ],
] as const) {
  test(`search reports whether there may be more with ${what}`, async () => {
    const Hub = groups.map((Metadata) => ({ Metadata }));
    const { run } = standIn(
      plexAnswers({ "/hubs/search": { MediaContainer: { Hub } } })
    );
    const result = await run(call(searchItems, { limit: 2, query: "film" }));
    assert.ok(result._tag === "Success");
    assert.deepEqual(
      result.success.items.map(({ id }) => id),
      ["101", "202"]
    );
    assert.equal(result.success.more, more);
  });
}

test("a short group that Plex says it cut means that there may be more", async () => {
  const { run } = standIn(
    plexAnswers({
      "/hubs/search": {
        MediaContainer: { Hub: [{ Metadata: [film], more: true }] },
      },
    })
  );
  const result = await run(call(searchItems, { query: "film" }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.items.length, 1);
  assert.equal(result.success.more, true);
});

test("lists On Deck, the watchlist and the server's video playlists", async () => {
  const { run } = standIn(
    plexAnswers({
      "/playlists": {
        MediaContainer: {
          Metadata: [
            {
              leafCount: 4,
              ratingKey: "900",
              smart: false,
              title: "Rainy day",
              playlistType: "video",
            },
          ],
        },
      },
    })
  );
  const result = await run(call(plex.lists, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.lists.map(
      ({ editable, id, kind }) => `${id}:${kind}:${editable}`
    ),
    [
      "on-deck:continue:false",
      "watchlist:watchlist:true",
      "playlist:900:playlist:true",
    ]
  );
  // The default account is named too, so (service, account, id) says which thing each answer is.
  assert.equal(result.success.account, "work");
});

test("a server that cannot be reached leaves the watchlist, and why the rest is missing", async () => {
  const { run } = standIn((sent) =>
    sent.target === undefined
      ? { body: {}, status: 200 }
      : new ServiceUnavailable({
          reason: "no address of it may carry its token",
          service: "plex-tv",
        })
  );
  const result = await run(call(plex.lists, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { account, incomplete, lists, next_cursor } = result.success;
  assert.deepEqual(
    [account, lists.map(({ id }) => id), next_cursor, incomplete?.code],
    ["work", ["watchlist"], null, "unavailable"]
  );
  assert.match(incomplete?.reason ?? "", /On Deck.*no address of it/u);
  // A later page holds nothing but the server's.
  const later = await run(Effect.flip(call(plex.lists, { cursor: "50" })));
  assert.ok(later._tag === "Success" && later.success instanceof ServiceFailed);
});

test("a server that stays silent leaves the watchlist, long before the layer gives up", async () => {
  const { run } = withConnect(
    // Under the worker, whose own waiting is what is measured.
    worker().pipe(Layer.provideMerge(TestClock.layer())),
    reaching(() => ({ body: {}, status: 200 })),
    {
      intercept: ({ functionId, payload }, proceed) =>
        functionId === connectRequest.id &&
        Predicate.hasProperty(payload, "target")
          ? Effect.never
          : proceed,
      service: plexTv.service,
    }
  );
  const result = await run(
    Effect.gen(function* waiting() {
      const startMs = yield* Clock.currentTimeMillis;
      const { incomplete, lists } = yield* call(plex.lists, {});
      const endMs = yield* Clock.currentTimeMillis;
      return { incomplete, lists, waitedMs: endMs - startMs };
    }).pipe(untilSettled)
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { incomplete, lists, waitedMs } = result.success;
  assert.deepEqual(
    [lists.map(({ id }) => id), incomplete?.code],
    [["watchlist"], "unavailable"]
  );
  assert.ok(waitedMs >= 8000 && waitedMs < 10_000, String(waitedMs));
});

test("an account nobody connected gets no watchlist, but the link to connect it", async () => {
  const sign_in_url = "http://127.0.0.1:3111/connect/start?service=plex";
  const { run } = standIn(
    new AccountNotFound({
      account: "typo",
      available: ["home"],
      service: "plex",
      sign_in_url,
    })
  );
  const result = await run(Effect.flip(call(plex.lists, { account: "typo" })));
  assert.ok(
    result._tag === "Success" && result.success instanceof ServiceFailed,
    JSON.stringify(result)
  );
  assert.deepEqual(
    [result.success.code, result.success.sign_in_url],
    ["account_not_found", sign_in_url]
  );
});

test("On Deck items carry show, season, episode, external ids and a link into Plex", async () => {
  const { run, sent } = standIn(
    plexAnswers({
      "/library/onDeck": {
        MediaContainer: { Metadata: [episode, film], totalSize: 2 },
      },
    })
  );
  const result = await run(call(plex.listItems, { list: "on-deck" }));
  assert.ok(result._tag === "Success");
  const [first, second] = result.success.entries.map(({ item }) => item);
  assert.deepEqual(first?.show, { episode: 3, season: 2, title: "A Show" });
  assert.equal(first?.duration_seconds, 1800);
  assert.deepEqual(second?.external_ids, {
    imdb: "tt0000001",
    plex: "5d776be17a53e9001e732ab9",
    tmdb: "42",
  });
  assert.equal(
    second?.url,
    `https://app.plex.tv/desktop/#!/server/${MACHINE}/details?key=%2Flibrary%2Fmetadata%2F101`
  );
  assert.equal(result.success.next_cursor, null);
  assert.deepEqual(sent.at(-1)?.query, {
    "X-Plex-Container-Size": "50",
    "X-Plex-Container-Start": "0",
    includeGuids: "1",
  });
});

test("putting a server film on the watchlist finds its plex.tv id and asks plex.tv", async () => {
  const { run, sent } = standIn(
    plexAnswers({
      "/library/metadata/101": { MediaContainer: { Metadata: [film] } },
    })
  );
  const result = await run(
    call(plex.addToList, { item_id: "101", list: "watchlist" })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.deepEqual(sent.at(-1), {
    method: "PUT",
    path: "/actions/addToWatchlist",
    query: { ratingKey: "5d776be17a53e9001e732ab9" },
    service: "plex-discover",
  });
});

test("progress and watched go to the server's own endpoints, in milliseconds", async () => {
  const { run, sent } = standIn(
    plexAnswers({ "/:/progress": {}, "/:/scrobble": {} })
  );
  const progress = await run(
    call(plex.setProgress, { item_id: "202", position_seconds: 754 })
  );
  assert.equal(progress._tag, "Success");
  assert.deepEqual(sent.at(-1)?.query, {
    identifier: "com.plexapp.plugins.library",
    key: "202",
    state: "stopped",
    time: "754000",
  });
  const watched = await run(
    call(plex.setWatched, { item_id: "202", watched: true })
  );
  assert.equal(watched._tag, "Success");
  assert.equal(sent.at(-1)?.path, "/:/scrobble");
});

test("an id that is not Plex's never reaches a path", async () => {
  const { run, sent } = standIn(plexAnswers({}));
  const result = await run(
    call(plex.setWatched, { item_id: "../library", watched: true })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceFailed
  );
  assert.equal(sent.length, 0);
});

test("a sign-in that ended reaches the layer as sign_in_required with its link", async () => {
  const { run } = standIn(
    new SignInRequired({
      account: "work",
      reason: "the key was refused",
      service: "plex",
      sign_in_url: "http://127.0.0.1:3111/connect/start?service=plex",
    })
  );
  const result = await run(call(plex.lists, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceFailed
  );
  assert.equal(result.failure.code, "sign_in_required");
  assert.equal(
    result.failure.sign_in_url,
    "http://127.0.0.1:3111/connect/start?service=plex"
  );
});

test("the server's history comes back as finished plays of the owner only, keyed by history entry", async () => {
  const { ratingKey: _gone, ...nameless } = film;
  const { run } = standIn(
    plexAnswers({
      "/status/sessions/history/all": {
        MediaContainer: {
          Metadata: [
            {
              ...film,
              accountID: 1,
              historyKey: "/status/sessions/history/7",
              viewedAt: 1_765_480_000,
            },
            {
              ...episode,
              accountID: 5,
              historyKey: "/status/sessions/history/8",
              viewedAt: 1_765_470_000,
            },
            // The owner's, without a time and without an item; then another's without a time.
            { ...film, accountID: 1, historyKey: "/h/3" },
            {
              ...nameless,
              accountID: 1,
              historyKey: "/h/4",
              viewedAt: 1_765_460_000,
            },
            { ...film, accountID: 5, historyKey: "/h/5" },
          ],
          totalSize: 5,
        },
      },
    })
  );
  const result = await run(call(plex.history, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.skipped, 2);
  assert.deepEqual(
    result.success.plays.map(
      ({ finished, item, key }) => `${item.id}:${finished}:${key}`
    ),
    ["101:true:history:/status/sessions/history/7"]
  );
});

test("a cursor that is none of the server's history is refused, and never reads it from the start", async () => {
  const { run, sent } = standIn(plexAnswers({}));
  const result = await run(call(plex.history, { cursor: "cursor-2" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceFailed,
    JSON.stringify(result)
  );
  assert.equal(result.failure.code, "refused");
  assert.ok(sent.every(({ path }) => !path.includes("history")));
});

test("following plays: one key per play across looks, a stop raised when it leaves, finished plays from history", async () => {
  recorded.length = 0;
  raised.length = 0;
  let sessions: unknown[] = [
    {
      ...episode,
      Player: { state: "playing", title: "Living Room TV" },
      Session: { id: "s1" },
      User: { id: "1", title: "owner" },
    },
    {
      ...film,
      Player: { state: "playing", title: "Phone" },
      Session: { id: "s2" },
      User: { id: "5", title: "guest" },
    },
  ];
  const { run } = standIn((sent) =>
    sent.path === "/status/sessions"
      ? { body: { MediaContainer: { Metadata: sessions } }, status: 200 }
      : plexAnswers({
          "/status/sessions/history/all": {
            MediaContainer: { Metadata: [], totalSize: 0 },
          },
        })(sent)
  );
  const first = await run(call(checkPlays, {}));
  sessions = [
    {
      ...episode,
      Player: { state: "paused", title: "Living Room TV" },
      Session: { id: "s1" },
      User: { id: "1", title: "owner" },
      viewOffset: 900_000,
    },
  ];
  await run(call(checkPlays, {}));
  sessions = [];
  await run(call(checkPlays, {}));
  assert.ok(first._tag === "Success");
  assert.deepEqual(first.success, {
    finished: 0,
    joined: false,
    lost: 0,
    playing: 1,
    recorded: 1,
  });
  assert.equal(recorded.length, 2);
  assert.equal(recorded[0]?.key, recorded[1]?.key);
  // Plays are kept under the account read through, the default's name included.
  assert.deepEqual(
    [...new Set(recorded.map((play) => play.account))],
    ["work"]
  );
  assert.equal(recorded[1]?.position_seconds, 900);
  assert.deepEqual(
    raised.map(({ state }) => state),
    ["playing", "paused", "stopped"]
  );
});

const historyOf = (entries: unknown[]) => ({
  "/status/sessions/history/all": {
    MediaContainer: { Metadata: entries, totalSize: entries.length },
  },
});

test("an episode played on under the same session id is a new play with its own key", async () => {
  recorded.length = 0;
  let sessions: unknown[] = [
    {
      ...episode,
      Player: { state: "playing", title: "TV" },
      Session: { id: "s1" },
      User: { id: "1", title: "owner" },
    },
  ];
  const { run } = standIn((sent) =>
    sent.path === "/status/sessions"
      ? { body: { MediaContainer: { Metadata: sessions } }, status: 200 }
      : plexAnswers(historyOf([]))(sent)
  );
  await run(call(checkPlays, {}));
  sessions = [
    {
      ...episode,
      Player: { state: "playing", title: "TV" },
      Session: { id: "s1" },
      User: { id: "1", title: "owner" },
      index: 4,
      ratingKey: "203",
    },
  ];
  await run(call(checkPlays, {}));
  assert.equal(recorded.length, 2);
  assert.notEqual(recorded[0]?.key, recorded[1]?.key);
  assert.deepEqual(
    recorded.map(({ viewer }) => viewer),
    [`${MACHINE}:1`, `${MACHINE}:1`]
  );
});

test("users named in the settings are found by name in live plays and by id in the history", async () => {
  recorded.length = 0;
  const { run } = standIn(
    (sent) => {
      if (sent.path === "/accounts") {
        return {
          body: {
            MediaContainer: {
              Account: [
                { id: 1, name: "owner" },
                { id: 7, name: "alice" },
              ],
            },
          },
          status: 200,
        };
      }
      if (sent.path === "/status/sessions") {
        return { body: { MediaContainer: { Metadata: [] } }, status: 200 };
      }
      return plexAnswers(
        historyOf([
          {
            ...film,
            accountID: 7,
            historyKey: "/h/1",
            viewedAt: 1_765_480_000,
          },
          {
            ...film,
            accountID: 1,
            historyKey: "/h/2",
            viewedAt: 1_765_470_000,
          },
        ])
      )(sent);
    },
    ["alice"]
  );
  const result = await run(call(checkPlays, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    recorded.map(({ key, viewer }) => `${key}:${viewer}`),
    [`history:/h/1:${MACHINE}:7`]
  );
});

test("plays the history could not take are read again at the next look", async () => {
  recorded.length = 0;
  const { run, sent } = standIn((request) =>
    request.path === "/status/sessions"
      ? { body: { MediaContainer: { Metadata: [] } }, status: 200 }
      : plexAnswers(
          historyOf([
            {
              ...film,
              accountID: 1,
              historyKey: "/h/9",
              viewedAt: 1_765_480_000,
            },
          ])
        )(request)
  );
  historyDown = true;
  const down = await run(call(checkPlays, {}));
  historyDown = false;
  await run(call(checkPlays, {}));
  assert.ok(down._tag === "Success");
  assert.equal(down.success.lost, 1);
  const sinces = sent
    .filter(({ path }) => path === "/status/sessions/history/all")
    .map(({ query }) => query?.["viewedAt>"]);
  // The second look reads from just before the play that was not kept.
  assert.ok(Number(sinces[1]) < 1_765_480_000, `read from ${sinces[1]}`);
  assert.equal(recorded.length, 1);
});

test("a check asked for while one runs joins it, so a burst of webhooks costs at most two looks", async () => {
  let looks = 0;
  const { run } = standIn((request) => {
    if (request.path === "/status/sessions") {
      looks += 1;
      return { body: { MediaContainer: { Metadata: [] } }, status: 200 };
    }
    return plexAnswers(historyOf([]))(request);
  });
  const results = await run(
    Effect.all(
      Array.from({ length: 5 }, () => call(checkPlays, {})),
      { concurrency: "unbounded" }
    )
  );
  assert.ok(results._tag === "Success");
  assert.ok(results.success.some(({ joined }) => joined));
  assert.ok(looks <= 2, `looked ${looks} times`);
});

test("a play keeps its key across a restart of the worker", async () => {
  recorded.length = 0;
  const sessions = [
    {
      ...film,
      Player: { state: "playing", title: "TV" },
      Session: { id: "abcSESSION" },
      User: { id: "1", title: "owner" },
      viewOffset: 60_000,
    },
  ];
  const answer = (sent: Sent) =>
    sent.path === "/status/sessions"
      ? { body: { MediaContainer: { Metadata: sessions } }, status: 200 }
      : plexAnswers(historyOf([]))(sent);
  // Two workers one after the other stand for a restart.
  await standIn(answer).run(call(checkPlays, {}));
  await standIn(answer).run(call(checkPlays, {}));
  assert.equal(recorded.length, 2);
  assert.equal(recorded[0]?.key, "session:abcSESSION:101");
  assert.equal(recorded[1]?.key, recorded[0]?.key);
});

/**
 * The worker on a test engine with `intercept` around every call it sends, and connect standing
 * in as far as a look needs it: the account, and the server's answers.
 */
const intercepted = (
  answer: (sent: Sent) => { readonly status: number; readonly body: unknown },
  intercept: NonNullable<TestLayerOptions["intercept"]>,
  onEvent: NonNullable<TestLayerOptions["onEvent"]>
) => {
  const connect = serve(
    implement(connectRequest, (input) =>
      Effect.sync(() => {
        const reply = isListing(input)
          ? { body: [HOME], status: 200 }
          : answer(input);
        return {
          account: input.account ?? "work",
          body: reply.body,
          content_type: null,
          headers: {},
          labels: [],
          status: reply.status,
        };
      })
    ),
    implement(getAccount, (input) =>
      Effect.succeed({
        account: input.account ?? "work",
        connected_at: "2026-01-01T00:00:00.000Z",
        default: input.account === undefined,
        identity: { id: "1", name: "someone@example.com" },
        labels: [],
        scopes: [],
        service: input.service,
        services: [input.service],
        sign_in_url: `http://127.0.0.1:3111/connect/start?service=${input.service}`,
        status: "connected" as const,
      })
    )
  );
  const layer = Layer.mergeAll(worker(), connect).pipe(
    Layer.provideMerge(testLayer({ intercept, onEvent }))
  );
  return async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(Effect.result(effect).pipe(Effect.provide(layer)));
};

/** A look whose plex::on-play fails on the way to the engine still succeeds, and keeps the play. */
const lookWithRaiseFailing = async (code: "TIMEOUT" | "FORBIDDEN") => {
  recorded.length = 0;
  raised.length = 0;
  const tried: string[] = [];
  const events: WideEvent[] = [];
  const run = intercepted(
    (sent) =>
      sent.path === "/status/sessions"
        ? {
            body: {
              MediaContainer: {
                Metadata: [
                  {
                    ...film,
                    Player: { state: "playing", title: "TV" },
                    Session: { id: "s1" },
                    User: { id: "1", title: "owner" },
                  },
                ],
              },
            },
            status: 200,
          }
        : plexAnswers(historyOf([]))(sent),
    (made, proceed) => {
      if (made.functionId !== onPlay.id) {
        return proceed;
      }
      // A raise always goes through the engine, even to a function this worker hosts.
      assert.equal(made.dispatch, "remote");
      tried.push(made.functionId);
      return Effect.fail(
        new CallFailed({
          code,
          functionId: made.functionId,
          message: `the engine answered ${code}`,
        })
      );
    },
    (event) => {
      events.push(event);
    }
  );
  const result = await run(call(checkPlays, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.playing, 1);
  assert.equal(recorded.length, 1);
  assert.deepEqual(tried, [onPlay.id]);
  assert.deepEqual(raised, []);
  // The look's wide event says the event was not raised, with the engine's code.
  assert.partialDeepStrictEqual(
    events.findLast((event) => event.action === checkPlays.id),
    { not_raised: { [onPlay.id]: code } }
  );
};

test("a look whose plex::on-play times out on the way to the engine still succeeds", async () => {
  await lookWithRaiseFailing("TIMEOUT");
});

test("a look whose plex::on-play the engine refuses still succeeds", async () => {
  await lookWithRaiseFailing("FORBIDDEN");
});
