// Every function that reads or changes something in Nebula is served with its real contract and
// refuses with NotOffered, naming the signed-in web sessions route in words. No refusal names how
// the site is reached (tests/scan.test.ts scans the rest).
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
import {
  moneyLive,
  nebulaLive,
  sendingLive,
  watchingLive,
} from "../src/functions.ts";
import { refusals, reasonFor, ROUTE } from "../src/refusals.ts";
import { settings } from "../src/settings.ts";

const watching = backendContracts("nebula");

const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) => {
  const events: WideEvent[] = [];
  const worker = serve(
    ...watchingLive,
    ...nebulaLive,
    ...sendingLive,
    ...moneyLive
  ).pipe(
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

/** What the tests send. */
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

/** Every call, and the refusal it answers with. */
const REFUSING = [
  [call(watching.lists, {}), refusals.lists],
  [call(watching.listItems, { list: "watch-later" }), refusals.listItems],
  [
    call(watching.addToList, { item_id: FIXTURES.item, list: "watch-later" }),
    refusals.listAdd,
  ],
  [
    call(watching.removeFromList, {
      item_id: FIXTURES.item,
      list: "watch-later",
    }),
    refusals.listRemove,
  ],
  [call(watching.subscriptions, {}), refusals.subscriptions],
  [
    call(watching.releases, { since: "2026-12-01T00:00:00Z" }),
    refusals.releases,
  ],
  [call(watching.progress, { item_ids: [FIXTURES.item] }), refusals.progress],
  [
    call(watching.setProgress, {
      item_id: FIXTURES.item,
      position_seconds: 90,
    }),
    refusals.setProgress,
  ],
  [
    call(watching.setWatched, { item_id: FIXTURES.item, watched: true }),
    refusals.watched,
  ],
  [call(watching.history, {}), refusals.history],
  [call(getChannel, { channel: FIXTURES.channel }), refusals.channel],
  [
    call(listChannelVideos, { channel: FIXTURES.channel }),
    refusals.channelVideos,
  ],
  [
    call(setFollowing, { channel: FIXTURES.channel, following: true }),
    refusals.follow,
  ],
  [call(listVideos, { exclusivity: ["original"] }), refusals.videos],
  [call(getVideo, { video: FIXTURES.video }), refusals.video],
  [call(searchVideos, { query: FIXTURES.query }), refusals.search],
  [call(listCategories, {}), refusals.categories],
  [call(getMembership, {}), refusals.membership],
] as const;

await test("every refusal has all its parts, and its capability reads lower-case mid-sentence", async () => {
  const { failures } = await failuresOf(REFUSING.map(([each]) => each));
  for (const failure of failures) {
    const { capability, reason, route } = asRefusal(failure);
    for (const part of [capability, reason, route]) {
      assert.notEqual(part.trim(), "");
    }
    assert.match(capability, /^[a-z]/u, capability);
  }
});

await test("the README quotes a refusal as the layer writes it", async () => {
  const { failures } = await failuresOf([
    call(watching.releases, { since: "2026-12-01T00:00:00Z" }),
  ]);
  const [failure] = failures;
  assert.ok(failure instanceof NotOffered);
  assert.match(failure.message, /^The nebula backend does not offer /u);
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
      route: ROUTE,
    }))
  );
});

await test("no refusal names how the site is reached", async () => {
  const { failures } = await failuresOf(REFUSING.map(([each]) => each));
  const texts = failures.map((failure) => {
    assert.ok(failure instanceof NotOffered || failure instanceof NotPossible);
    return { text: failure.message, where: failure.capability };
  });
  assert.equal(texts.length, REFUSING.length);
  assert.deepEqual(scanForLeaks(texts, "nebula.tv", layerNames()), []);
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
    call(getChannel, { channel: FIXTURES.channel }),
  ]);
  assert.deepEqual(
    events.map(({ nebula }) => nebula),
    [
      {
        account: "personal",
        include_podcasts: true,
        refused: refusals.lists.capability,
      },
      { include_podcasts: true, refused: refusals.channel.capability },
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
