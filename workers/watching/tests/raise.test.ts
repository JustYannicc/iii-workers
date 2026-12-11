// watching::on-watch goes through the engine, so a raise can time out or be refused there. The
// play is still recorded, corrected and forgotten: a raise that fails is logged, never the call's.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import { call, serve, testLayer } from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { CallFailed } from "iii-effect/contract";

import manifest from "../package.json" with { type: "json" };
import {
  correct,
  forget,
  getPlay,
  NoSuchPlay,
  onWatch,
  record,
} from "../src/contracts.ts";
import {
  correctLive,
  forgetLive,
  getPlayLive,
  onWatchLive,
  recordLive,
} from "../src/history.ts";
import { settings } from "../src/settings.ts";
import { migrate } from "../src/store.ts";

/** The history's functions on a test worker whose every watching::on-watch fails with `code`. */
const failingRaises = (code: "TIMEOUT" | "FORBIDDEN") => {
  const raises: { readonly dispatch: string | undefined }[] = [];
  const database = databaseInMemory();
  const live = serve(
    recordLive,
    correctLive,
    forgetLive,
    getPlayLive,
    onWatchLive
  ).pipe(
    Layer.provide(
      Layer.effectDiscard(migrate).pipe(Layer.provideMerge(sqlClient({})))
    ),
    Layer.provide(
      settings.of({
        finished_fraction: 0.9,
        merge_minutes: 60,
        service_timeout_seconds: 5,
      })
    ),
    Layer.provideMerge(database.layer),
    Layer.provideMerge(
      testLayer({
        intercept: (made, proceed) => {
          if (made.functionId !== onWatch.id) {
            return proceed;
          }
          raises.push({ dispatch: made.dispatch });
          return Effect.fail(
            new CallFailed({
              code,
              functionId: made.functionId,
              message: `the engine answered ${code}`,
            })
          );
        },
        name: manifest.name,
      })
    )
  );
  return { live, raises };
};

const throughFailedRaises = async (code: "TIMEOUT" | "FORBIDDEN") => {
  const { live, raises } = failingRaises(code);
  const result = await Effect.runPromise(
    Effect.result(
      Effect.gen(function* steps() {
        const started = yield* call(record, {
          at: "2026-12-11T20:00:00Z",
          item: {
            duration_seconds: 6000,
            external_ids: { imdb: "tt0000001" },
            id: "101",
            kind: "movie",
            plays_in: "Plex on a home server",
            service: "plex",
            title: "A Film",
            url: "https://app.plex.tv/desktop#!/server/s/details?key=%2Flibrary%2Fmetadata%2F101",
          },
          position_seconds: 60,
        });
        const kept = yield* call(getPlay, { id: started.event.id });
        const corrected = yield* call(correct, {
          finished: true,
          id: started.event.id,
        });
        const forgotten = yield* call(forget, { id: started.event.id });
        const gone = yield* Effect.flip(
          call(getPlay, { id: started.event.id })
        );
        return { corrected, forgotten, gone, kept, started };
      })
    ).pipe(Effect.provide(live))
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { corrected, forgotten, gone, kept, started } = result.success;
  assert.equal(started.change, "started");
  assert.equal(kept.id, started.event.id);
  assert.equal(corrected.finished, true);
  assert.equal(forgotten.id, started.event.id);
  assert.ok(gone instanceof NoSuchPlay);
  // Started, corrected and forgotten were each raised once, through the engine, and failed there.
  assert.deepEqual(raises, [
    { dispatch: "remote" },
    { dispatch: "remote" },
    { dispatch: "remote" },
  ]);
};

await test("a raise that times out fails no record, correction or forget", async () => {
  await throughFailedRaises("TIMEOUT");
});

await test("a raise the engine refuses fails no record, correction or forget", async () => {
  await throughFailedRaises("FORBIDDEN");
});
