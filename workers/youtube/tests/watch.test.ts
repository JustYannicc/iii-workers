// The look behind youtube::on-upload and youtube::on-live, on connect's stand-in and the test
// layer's state: the first look records and raises nothing; later ones raise a new upload and a
// channel going live; two copies looking at once against one state raise each change at least
// once, every raise of it under the same event_id. The events are served by handlers that record
// what they were raised with.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Predicate, Schema } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";

import { onLive, onUpload, watching } from "../src/contracts.ts";
import { checkAccount } from "../src/watch.ts";
import {
  entry,
  ok,
  page,
  resourceOf,
  standIn,
  subscription,
  success,
  video,
} from "./fixtures.ts";

/** What the channel has put out, newest first, and whether each is live. */
const world: { uploads: string[]; live: Record<string, string> } = {
  live: {},
  uploads: [],
};

/** The worker on connect's stand-in, with the look and recorders of both events. */
const standInFor = (tuned: Parameters<typeof standIn>[1] = {}) => {
  const raised: string[] = [];
  const ids: string[] = [];
  const Looked = Schema.Struct({
    first: Schema.Boolean,
    live: Schema.Int,
    moved: Schema.Boolean,
    uploads: Schema.Int,
  });
  // The look runs inside an invocation on an engine (the schedule's); here, inside this one.
  const look = defineFunction({
    description: "Runs one look at the default account.",
    error: Schema.Unknown,
    id: "test::look",
    input: Schema.Struct({}),
    output: Looked,
  });
  const recording = serve(
    implement(look, () => checkAccount("")),
    implement(onUpload, (event) =>
      Effect.sync(() => {
        raised.push(`upload ${event.item.id}`);
        ids.push(event.event_id);
        return event;
      })
    ),
    implement(onLive, (event) =>
      Effect.sync(() => {
        raised.push(`live ${event.item.id}`);
        ids.push(event.event_id);
        return event;
      })
    )
  );
  const stand = standIn(
    (request) => {
      switch (resourceOf(request)) {
        case "subscriptions": {
          return ok(page([subscription("UCa")]));
        }
        case "channels": {
          return ok(
            page([
              {
                contentDetails: { relatedPlaylists: { uploads: "UUa" } },
                id: "UCa",
              },
            ])
          );
        }
        case "playlistItems": {
          return ok(
            page(
              world.uploads.map((id, at) =>
                entry(`e-${id}`, id, `2026-12-1${at}T09:00:00Z`)
              )
            )
          );
        }
        default: {
          const asked = (request.query?.id ?? "")
            .split(",")
            .filter((id) => id !== "");
          return ok(
            page(
              asked.map((id) => video(id, { live: world.live[id] ?? "none" }))
            )
          );
        }
      }
    },
    tuned,
    { serve: recording }
  );
  return { ids, look, raised, ...stand };
};

const youtube = standInFor();

await test("the first look raises nothing; later looks raise each upload and each channel going live once", async () => {
  const { look, raised, run } = youtube;
  const looks = success(
    await run(
      Effect.gen(function* looking() {
        world.uploads = ["v1"];
        const first = yield* call(look, {});
        // A new video, and a stream waiting to start.
        world.uploads = ["v3", "v2", "v1"];
        world.live = { v3: "upcoming" };
        const second = yield* call(look, {});
        // The stream starts.
        world.live = { v3: "live" };
        const third = yield* call(look, {});
        // Nothing changed.
        const fourth = yield* call(look, {});
        return [first, second, third, fourth];
      })
    )
  );
  assert.deepEqual(
    looks.map(({ first, live, uploads }) => [first, uploads, live]),
    [
      [true, 0, 0],
      [false, 1, 0],
      [false, 0, 1],
      [false, 0, 0],
    ]
  );
  assert.deepEqual(raised, ["upload v2", "live v3"]);
});

await test("two copies looking at once raise each upload at least once, always under the same event_id", async () => {
  const { ids, look, raised, run } = standInFor();
  success(
    await run(
      Effect.gen(function* racing() {
        world.uploads = ["v1"];
        world.live = {};
        yield* call(look, {});
        world.uploads = ["v4", "v1"];
        yield* Effect.all([call(look, {}), call(look, {})], { concurrency: 2 });
        // A later look: whichever copy recorded v4, it is not raised again.
        yield* call(look, {});
      })
    )
  );
  assert.ok(raised.length >= 1, "v4 is raised");
  assert.ok(raised.every((each) => each === "upload v4"));
  assert.deepEqual([...new Set(ids)], ["youtube:work:upload:v4"]);
  assert.ok(raised.length <= 2, "only the two racing looks raised it");
});

await test("a look spends only its share of the day's units, and leaves the rest for calls", async () => {
  // A look of one channel is 5 units: the channel check, a page of subscriptions, the channel,
  // its uploads, and the videos' details. With 10 units and half for looks, one look fits and the
  // second is refused before it sends anything; a call someone makes still answers.
  const { look, run, sent } = standInFor({
    daily_units: 10,
    look_share_percent: 50,
  });
  const { first, second, answered } = success(
    await run(
      Effect.gen(function* sharing() {
        world.uploads = ["v1"];
        world.live = {};
        const once = yield* Effect.result(call(look, {}));
        const sentBefore = sent.length;
        const twice = yield* Effect.flip(call(look, {}));
        const after = sent.length;
        const made = yield* Effect.result(call(watching.subscriptions, {}));
        return {
          answered: made,
          first: once,
          second: { refused: twice, sent: after - sentBefore },
        };
      })
    )
  );
  assert.equal(first._tag, "Success");
  // The test's look function passes its failure on in a CallFailed: read it by its words.
  assert.ok(Predicate.hasProperty(second.refused, "message"));
  assert.match(String(second.refused.message), /5 of 5 look_units/u);
  assert.equal(second.sent, 0);
  assert.equal(answered._tag, "Success");
});
