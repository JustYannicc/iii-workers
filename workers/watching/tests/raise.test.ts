// watching::on-watch goes through the engine, so a raise can time out or be refused there. The
// play is still recorded, corrected and forgotten: a raise that fails is logged, never the call's.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, serve, testLayer } from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { CallFailed } from "iii-effect/contract";
import { GateStandIn } from "person-approval/testing";
import { test } from "vitest";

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

/** approval-gate's receipts, standing in. */
const gate = new GateStandIn();

/** The history's functions on a test worker whose every watching::on-watch fails with `code`. */
const failingRaises = (code: "TIMEOUT" | "FORBIDDEN") => {
  const raises: { readonly dispatch: string | undefined }[] = [];
  const events: WideEvent[] = [];
  const database = databaseInMemory();
  const live = serve(
    recordLive,
    correctLive,
    forgetLive,
    getPlayLive,
    onWatchLive,
    gate.consume
  ).pipe(
    Layer.provide(
      Layer.effectDiscard(migrate).pipe(Layer.provideMerge(sqlClient({})))
    ),
    Layer.provide(
      settings.of({
        finished_fraction: 0.9,
        merge_minutes: 60,
        my_viewers: [],
        service_timeout_seconds: 5,
      })
    ),
    Layer.provideMerge(database.layer),
    Layer.provideMerge(
      testLayer({
        caller: { worker: "harness" },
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
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  return { events, live, raises };
};

const throughFailedRaises = async (code: "TIMEOUT" | "FORBIDDEN") => {
  const { events, live, raises } = failingRaises(code);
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
        const forgetting = {
          id: started.event.id,
          started_at_now: started.event.started_at,
          title_now: started.event.item.title,
        };
        gate.allow(forget, forgetting, "s_1");
        const forgotten = yield* call(forget, forgetting, {
          metadata: { __harness_session: "s_1" },
        });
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
  // Each call's wide event says the event was not raised, with the engine's code.
  for (const action of [record.id, correct.id, forget.id]) {
    assert.partialDeepStrictEqual(
      events.find((event) => event.action === action),
      { not_raised: { [onWatch.id]: code } },
      action
    );
  }
};

test("a raise that times out fails no record, correction or forget", async () => {
  await throughFailedRaises("TIMEOUT");
});

test("a raise the engine refuses fails no record, correction or forget", async () => {
  await throughFailedRaises("FORBIDDEN");
});
