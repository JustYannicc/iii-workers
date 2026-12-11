// Every function is served with its real contract and refuses: with NotOffered naming the web
// sessions route in words, and marking watched with NotPossible, since Dropout's own app has no
// control for it. No refusal, doc or fixture names how the site is reached.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { backendContracts, OPERATIONS } from "watching/backend";
import { listReleases } from "watching/contracts";
import { withWatching } from "watching/testing";

import manifest from "../package.json" with { type: "json" };
import {
  changeMembership,
  getSeries,
  listEpisodes,
  listProfiles,
  listSeries,
  NotOffered,
  NotPossible,
  searchVideos,
} from "../src/contracts.ts";
import { dropoutLive, moneyLive, watchingLive } from "../src/functions.ts";
import { plans, reasonFor, routeFor, WATCHED } from "../src/plans.ts";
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

/** What the tests send, kept in one place so the scan below reads them too. */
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

/** Every call that refuses with NotOffered, and the plan it refuses with. */
const REFUSING = [
  [call(watching.lists, {}), plans.lists],
  [call(watching.listItems, { list: "my-list" }), plans.listItems],
  [
    call(watching.addToList, { item_id: FIXTURES.series, list: "my-list" }),
    plans.listAdd,
  ],
  [
    call(watching.removeFromList, {
      item_id: FIXTURES.series,
      list: "my-list",
    }),
    plans.listRemove,
  ],
  [call(watching.subscriptions, {}), plans.subscriptions],
  [call(watching.releases, { since: "2026-12-01T00:00:00Z" }), plans.releases],
  [call(watching.progress, { item_ids: [FIXTURES.episode] }), plans.progress],
  [
    call(watching.setProgress, {
      item_id: FIXTURES.episode,
      position_seconds: 90,
    }),
    plans.setProgress,
  ],
  [call(watching.history, {}), plans.history],
  [call(listSeries, {}), plans.series],
  [call(getSeries, { series: FIXTURES.series }), plans.seriesOne],
  [call(listEpisodes, { season: 1, series: FIXTURES.series }), plans.episodes],
  [call(searchVideos, { query: FIXTURES.query }), plans.search],
  [call(listProfiles, {}), plans.profiles],
  [call(changeMembership, { action: "cancel" }), plans.membershipChange],
] as const;

await test("each function refuses with its own capability and reason, and the route in words", async () => {
  const { failures } = await failuresOf(REFUSING.map(([each]) => each));
  assert.deepEqual(
    failures.map((failure) => {
      const { capability, reason, route } = asRefusal(failure);
      return { capability, reason, route };
    }),
    REFUSING.map(([, plan]) => ({
      capability: plan.capability,
      reason: reasonFor(plan),
      route: routeFor(plan),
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

/** What would mean the site's internals leaked: an address, a path, a credential's name. */
const INTERNALS = [
  /https?:\/\//iu,
  // A host name: any word ending in a top-level domain, other than this repository's files.
  /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?!(?:ts|js|mjs|json|ya?ml|md|html)\b)[a-z]{2,}\b/iu,
  // A path of the site: two or more segments after a slash.
  /(?:^|[\s`'"(])\/[\w.-]+\/[\w.:<>-]+/u,
  /\b(?:bearer|authorization|cookies?|tokens?|headers?)\b/iu,
];

/** The text a reader sees: link targets to this repository's pages are left out. */
const readable = (file: string) =>
  readFileSync(new URL(file, import.meta.url), "utf-8").replaceAll(
    /\]\(https:\/\/github\.com\/JustYannicc\/iii-workers\/[^)]*\)/gu,
    "]"
  );

await test("no refusal, doc or fixture names how the site is reached", async () => {
  const { failures } = await failuresOf([
    ...REFUSING.map(([each]) => each),
    call(watching.setWatched, { item_id: FIXTURES.episode, watched: true }),
  ]);
  const texts = [
    ...failures.map((failure) => {
      assert.ok(
        failure instanceof NotOffered || failure instanceof NotPossible
      );
      return failure.message;
    }),
    readable("../README.md"),
    readable("../skills/SKILL.md"),
    JSON.stringify(FIXTURES),
  ];
  for (const text of texts) {
    for (const internal of INTERNALS) {
      assert.doesNotMatch(text, internal);
    }
  }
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
      { account: "home", profile: "Kids", refused: plans.lists.capability },
      { refused: plans.lists.capability },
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
