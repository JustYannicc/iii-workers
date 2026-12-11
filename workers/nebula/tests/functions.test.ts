// Every function is served with its real contract and refuses with NotOffered, naming the signed-in
// web sessions route in words. No refusal, doc or fixture names how the site is reached.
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
  getChannel,
  getMembership,
  getVideo,
  listCategories,
  listChannelVideos,
  listVideos,
  NotOffered,
  NotPossible,
  searchVideos,
  setFollowing,
} from "../src/contracts.ts";
import { moneyLive, nebulaLive, watchingLive } from "../src/functions.ts";
import { plans, reasonFor, ROUTE } from "../src/plans.ts";
import { settings } from "../src/settings.ts";

const watching = backendContracts("nebula");

const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) => {
  const events: WideEvent[] = [];
  const worker = serve(...watchingLive, ...nebulaLive, ...moneyLive).pipe(
    Layer.provide(settings.of({ include_podcasts: true })),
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
  calls: readonly Effect.Effect<unknown, unknown, IIIWorker>[]
) => {
  const { events, result } = await run(
    Effect.all(calls.map((each) => Effect.flip(each)))
  );
  assert.ok(result._tag === "Success");
  return { events, failures: result.success };
};

const asRefusal = (failure: unknown) => {
  assert.ok(failure instanceof NotOffered);
  assert.equal(failure.service, "nebula");
  return failure;
};

/** What the tests send, kept in one place so the scan below reads them too. */
const FIXTURES = {
  channel: "a-creator",
  item: "an-item-id",
  query: "a search",
  video: "a-video",
} as const;

await test("serves every operation of the watching layer for nebula, and its version", () => {
  assert.deepEqual(
    watchingLive.map(({ spec }) => spec.id).toSorted(),
    [...OPERATIONS, "version"]
      .map((operation) => `nebula::watching::${operation}`)
      .toSorted()
  );
});

/** Every call, and the plan it refuses with. */
const REFUSING = [
  [call(watching.lists, {}), plans.lists],
  [call(watching.listItems, { list: "watch-later" }), plans.listItems],
  [
    call(watching.addToList, { item_id: FIXTURES.item, list: "watch-later" }),
    plans.listAdd,
  ],
  [
    call(watching.removeFromList, {
      item_id: FIXTURES.item,
      list: "watch-later",
    }),
    plans.listRemove,
  ],
  [call(watching.subscriptions, {}), plans.subscriptions],
  [call(watching.releases, { since: "2026-12-01T00:00:00Z" }), plans.releases],
  [call(watching.progress, { item_ids: [FIXTURES.item] }), plans.progress],
  [
    call(watching.setProgress, {
      item_id: FIXTURES.item,
      position_seconds: 90,
    }),
    plans.setProgress,
  ],
  [
    call(watching.setWatched, { item_id: FIXTURES.item, watched: true }),
    plans.watched,
  ],
  [call(watching.history, {}), plans.history],
  [call(getChannel, { channel: FIXTURES.channel }), plans.channel],
  [call(listChannelVideos, { channel: FIXTURES.channel }), plans.channelVideos],
  [
    call(setFollowing, { channel: FIXTURES.channel, following: true }),
    plans.follow,
  ],
  [call(listVideos, { exclusivity: ["original"] }), plans.videos],
  [call(getVideo, { video: FIXTURES.video }), plans.video],
  [call(searchVideos, { query: FIXTURES.query }), plans.search],
  [call(listCategories, {}), plans.categories],
  [call(getMembership, {}), plans.membership],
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
      route: ROUTE,
    }))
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
  const { failures } = await failuresOf(REFUSING.map(([each]) => each));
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

await test("following a creator is a write the rules see, with its account", () => {
  const { guarding } = setFollowing;
  assert.ok(guarding !== undefined && "facts" in guarding);
  assert.deepEqual(
    guarding.facts({ channel: FIXTURES.channel, following: true }),
    { effect: "write" }
  );
  assert.deepEqual(
    guarding.facts({
      account: "personal",
      channel: FIXTURES.channel,
      following: false,
    }),
    { account: "personal", effect: "write" }
  );
});

await test("the contract refuses a channel or video that is not a slug or an id, before anything is sent", async () => {
  const { events, failures } = await failuresOf([
    call(getChannel, { channel: "A Creator" }),
    call(getChannel, { channel: "a creator!" }),
    call(getVideo, { video: "A Video" }),
  ]);
  assert.equal(failures.length, 3);
  for (const failure of failures) {
    assert.ok(!(failure instanceof NotOffered));
  }
  // The caller's own schema refused them, so no invocation ran and none left a wide event.
  assert.ok(events.every(({ nebula }) => nebula === undefined));
});

await test("the account and the settings reach the wide event", async () => {
  const { events } = await failuresOf([
    call(watching.lists, { account: "personal" }),
    call(setFollowing, { channel: FIXTURES.channel, following: false }),
  ]);
  assert.deepEqual(
    events.map(({ nebula }) => nebula),
    [
      {
        account: "personal",
        include_podcasts: true,
        refused: plans.lists.capability,
      },
      { include_podcasts: true, refused: plans.follow.capability },
    ]
  );
});

await test("the watching layer finds nebula on its own version, and reports its refusal as a problem", async () => {
  const layer = withWatching(
    [...watchingLive, ...nebulaLive],
    {},
    settings.of({ include_podcasts: true })
  );
  const result = await layer.run(
    call(listReleases, { services: ["nebula"], since: "2026-12-01T00:00:00Z" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.items, []);
  assert.deepEqual(
    result.success.problems.map(({ code, service }) => `${service}:${code}`),
    ["nebula:not_offered"]
  );
});
