// Every function that reads or changes something in Dropout is served with its real contract and
// refuses: with NotOffered naming the web sessions route in words, and marking watched with
// NotPossible, since Dropout's own app has no control for it. No refusal names how the site is
// reached (tests/scan.test.ts scans the rest).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { backendContracts, OPERATIONS } from "watching/backend";
import { listReleases } from "watching/contracts";
import { layerNames, scanForLeaks, withWatching } from "watching/testing";

import manifest from "../package.json" with { type: "json" };
import {
  getSeries,
  listEpisodes,
  listProfiles,
  listSeries,
  NotOffered,
  NotPossible,
  searchVideos,
} from "../src/contracts.ts";
import { dropoutLive, moneyLive, watchingLive } from "../src/functions.ts";
import { refusals, reasonFor, routeFor, WATCHED } from "../src/refusals.ts";
import { settings } from "../src/settings.ts";

const watching = backendContracts("dropout");

const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  profiles: Record<string, string> = {}
) => {
  const events: WideEvent[] = [];
  const worker = serve(...watchingLive, ...dropoutLive, ...moneyLive).pipe(
    Layer.provide(settings.of({ profiles })),
    Layer.provideMerge(
      testLayer({
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(worker))
  );
  return { events, result };
};

/** Calls one after another on one worker; each must fail, and the failures come back in order. */
const failuresOf = async (
  calls: readonly Effect.Effect<unknown, unknown, IIIWorker>[],
  profiles: Record<string, string> = {}
) => {
  const { events, result } = await run(
    Effect.all(calls.map((each) => Effect.flip(each))),
    profiles
  );
  assert.ok(result._tag === "Success");
  return { events, failures: result.success };
};

const asRefusal = (failure: unknown) => {
  assert.ok(failure instanceof NotOffered);
  assert.equal(failure.service, "dropout");
  return failure;
};

/** What the tests send. */
const FIXTURES = {
  episode: "an-episode-id",
  query: "a search",
  series: "a-series",
} as const;

await test("serves every operation of the watching layer for dropout, and its version", () => {
  assert.deepEqual(
    watchingLive.map(({ spec }) => spec.id).toSorted(),
    [...OPERATIONS, "version"]
      .map((operation) => `dropout::watching::${operation}`)
      .toSorted()
  );
});

/** Every call that refuses with NotOffered, and the refusal it answers with. */
const REFUSING = [
  [call(watching.lists, {}), refusals.lists],
  [call(watching.listItems, { list: "my-list" }), refusals.listItems],
  [
    call(watching.addToList, { item_id: FIXTURES.series, list: "my-list" }),
    refusals.listAdd,
  ],
  [
    call(watching.removeFromList, {
      item_id: FIXTURES.series,
      list: "my-list",
    }),
    refusals.listRemove,
  ],
  [call(watching.subscriptions, {}), refusals.subscriptions],
  [
    call(watching.releases, { since: "2026-12-01T00:00:00Z" }),
    refusals.releases,
  ],
  [
    call(watching.progress, { item_ids: [FIXTURES.episode] }),
    refusals.progress,
  ],
  [
    call(watching.setProgress, {
      item_id: FIXTURES.episode,
      position_seconds: 90,
    }),
    refusals.setProgress,
  ],
  [call(watching.history, {}), refusals.history],
  [call(listSeries, {}), refusals.series],
  [call(getSeries, { series: FIXTURES.series }), refusals.seriesOne],
  [
    call(listEpisodes, { season: 1, series: FIXTURES.series }),
    refusals.episodes,
  ],
  [call(searchVideos, { query: FIXTURES.query }), refusals.search],
  [call(listProfiles, {}), refusals.profiles],
] as const;

await test("every refusal has all its parts, and its capability reads lower-case mid-sentence", async () => {
  const { failures } = await failuresOf([
    ...REFUSING.map(([each]) => each),
    call(watching.setWatched, { item_id: FIXTURES.episode, watched: true }),
  ]);
  assert.equal(failures.length, REFUSING.length + 1);
  for (const failure of failures) {
    assert.ok(failure instanceof NotOffered || failure instanceof NotPossible);
    const parts = [
      failure.capability,
      failure.reason,
      ...(failure instanceof NotOffered ? [failure.route] : []),
    ];
    for (const part of parts) {
      assert.notEqual(part.trim(), "");
    }
    assert.match(failure.capability, /^[a-z]/u, failure.capability);
  }
});

await test("the README quotes a refusal as the layer writes it", async () => {
  const { failures } = await failuresOf([
    call(watching.listItems, { list: "my-list" }),
  ]);
  const [failure] = failures;
  assert.ok(failure instanceof NotOffered);
  assert.match(failure.message, /^The dropout backend does not offer /u);
  assert.ok(
    readFileSync(new URL("../README.md", import.meta.url), "utf-8").includes(
      failure.message
    ),
    failure.message
  );
});

await test("each function refuses with its own capability and reason, and the route in words", async () => {
  const { failures } = await failuresOf(REFUSING.map(([each]) => each));
  assert.deepEqual(
    failures.map((failure) => {
      const { capability, reason, route } = asRefusal(failure);
      return { capability, reason, route };
    }),
    REFUSING.map(([, refusal]) => ({
      capability: refusal.capability,
      reason: reasonFor(refusal),
      route: routeFor(refusal),
    }))
  );
});

await test("marking watched is not possible: Dropout's own app has no control for it", async () => {
  const { failures } = await failuresOf([
    call(watching.setWatched, { item_id: FIXTURES.episode, watched: true }),
  ]);
  const [failure] = failures;
  assert.ok(failure instanceof NotPossible);
  assert.deepEqual(
    {
      capability: failure.capability,
      reason: failure.reason,
      service: failure.service,
    },
    { ...WATCHED, service: "dropout" }
  );
});

await test("no refusal names how the site is reached", async () => {
  const { failures } = await failuresOf([
    ...REFUSING.map(([each]) => each),
    call(watching.setWatched, { item_id: FIXTURES.episode, watched: true }),
  ]);
  const texts = failures.map((failure) => {
    assert.ok(failure instanceof NotOffered || failure instanceof NotPossible);
    return { text: failure.message, where: failure.capability };
  });
  assert.equal(texts.length, REFUSING.length + 1);
  assert.deepEqual(scanForLeaks(texts, "dropout.tv", layerNames()), []);
});

await test("the contract refuses a season below 1 or a series that is not a slug, before anything is sent", async () => {
  const { events, failures } = await failuresOf([
    call(listEpisodes, { season: 0, series: FIXTURES.series }),
    call(listEpisodes, { season: 1, series: "A Series" }),
  ]);
  assert.equal(failures.length, 2);
  for (const failure of failures) {
    assert.ok(!(failure instanceof NotOffered));
  }
  // The caller's own schema refused them, so no invocation ran and none left a wide event.
  assert.ok(events.every(({ dropout }) => dropout === undefined));
});

await test("each account's profile from the settings reaches the wide event", async () => {
  const { events } = await failuresOf(
    [call(watching.lists, { account: "home" }), call(watching.lists, {})],
    { home: "Kids" }
  );
  assert.deepEqual(
    events.map(({ dropout }) => dropout),
    [
      { account: "home", profile: "Kids", refused: refusals.lists.capability },
      { refused: refusals.lists.capability },
    ]
  );
});

await test("the watching layer finds dropout on its own version, and reports its refusal as a problem", async () => {
  const layer = withWatching(
    [...watchingLive, ...dropoutLive],
    {},
    settings.of({ profiles: {} })
  );
  const result = await layer.run(
    call(listReleases, { services: ["dropout"], since: "2026-12-01T00:00:00Z" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.items, []);
  assert.deepEqual(
    result.success.problems.map(({ code, service }) => `${service}:${code}`),
    ["dropout:not_offered"]
  );
});
