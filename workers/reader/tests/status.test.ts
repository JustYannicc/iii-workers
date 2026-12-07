// reader::status against stand-ins for the engine's function list and the media worker: what
// it says when the media worker is there, cannot reach sites, has speech off, or is absent.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import { status as mediaStatus } from "signalbox-media/contracts";

import { status } from "../src/contracts.ts";
import { listFunctions, statusLive } from "../src/status.ts";

type Ability = "site" | "speech" | "files";

/** The video entry of reader::status, on an engine with these functions and media abilities. */
const videoEntry = async (
  functions: readonly string[],
  media: Partial<Record<Ability, boolean>> = {}
) => {
  const engine = serve(
    statusLive,
    implement(listFunctions, () =>
      Effect.succeed({
        functions: functions.map((id) => ({ function_id: id })),
      })
    ),
    implement(mediaStatus, () =>
      Effect.succeed({
        abilities: (["site", "speech", "files"] as const).map((ability) => ({
          ability,
          does: ability,
          note: media[ability] === false ? `${ability} is missing` : "fine",
          ready: media[ability] ?? true,
        })),
      })
    )
  ).pipe(Layer.provideMerge(testLayer()));
  const answer = await Effect.runPromise(
    call(status, {}).pipe(Effect.provide(engine))
  );
  const entry = answer.abilities.find((each) => each.reads.startsWith("video"));
  assert.ok(entry !== undefined);
  return entry;
};

await test("video is ready through the media worker; captions only when its speech is not", async () => {
  const ready = await videoEntry(["web::fetch", "media::transcript"]);
  assert.equal(ready.ready, true);
  assert.match(ready.note, /through the media worker/u);
  const captionsOnly = await videoEntry(["web::fetch", "media::transcript"], {
    speech: false,
  });
  assert.equal(captionsOnly.ready, true);
  assert.match(captionsOnly.note, /captions only: speech is missing/u);
  // Downloads are not the reader's business.
  const noFiles = await videoEntry(["web::fetch", "media::transcript"], {
    files: false,
  });
  assert.equal(noFiles.ready, true);
});

await test("video is not ready when the media worker is absent or cannot reach sites", async () => {
  const absent = await videoEntry(["web::fetch"]);
  assert.equal(absent.ready, false);
  assert.match(absent.note, /media worker is not on this engine/u);
  const blind = await videoEntry(["web::fetch", "media::transcript"], {
    site: false,
  });
  assert.equal(blind.ready, false);
  assert.match(blind.note, /cannot reach sites: site is missing/u);
});
