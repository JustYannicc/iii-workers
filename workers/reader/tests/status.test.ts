// reader::status against stand-ins for the engine's function list and the media worker: what
// it says when the media worker is there, cannot reach sites, has speech off, or is absent.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import { status as mediaStatus } from "media/contracts";

import { status } from "../src/contracts.ts";
import { Host, HOST_DEFAULTS } from "../src/host.ts";
import { listFunctions, statusLive } from "../src/status.ts";
import { webFetch } from "../src/upstream-contracts.ts";

type Ability = "site" | "speech" | "files" | "strict";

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
    // web refuses this host's own addresses, as it must.
    implement(webFetch, () =>
      Effect.succeed({ error: "blocked_host", ok: false })
    ),
    implement(mediaStatus, () =>
      Effect.succeed({
        abilities: (["site", "speech", "files", "strict"] as const).map(
          (ability) => ({
            ability,
            does: ability,
            note: media[ability] === false ? `${ability} is missing` : "fine",
            ready: media[ability] ?? true,
          })
        ),
      })
    )
  ).pipe(
    Layer.provideMerge(testLayer()),
    Layer.provideMerge(Layer.succeed(Host, HOST_DEFAULTS))
  );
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

await test("video is not ready where the media worker starts no strict transcript", async () => {
  const loose = await videoEntry(["web::fetch", "media::transcript"], {
    strict: false,
  });
  assert.equal(loose.ready, false);
  assert.match(
    loose.note,
    /no strict transcript: its container is strict is missing/u
  );
});

/** The web entry of reader::status, with web refusing this host's own addresses or fetching them. */
const webEntry = async (refusesLoopback: boolean | "silent") => {
  const engine = serve(
    statusLive,
    implement(listFunctions, () =>
      Effect.succeed({ functions: [{ function_id: "web::fetch" }] })
    ),
    implement(webFetch, () =>
      refusesLoopback === "silent"
        ? Effect.die("web::fetch does not answer")
        : Effect.succeed(
            refusesLoopback
              ? { error: "blocked_host", ok: false }
              : { error: "transport_error", ok: false }
          )
    )
  ).pipe(
    Layer.provideMerge(testLayer()),
    Layer.provideMerge(Layer.succeed(Host, HOST_DEFAULTS))
  );
  const answer = await Effect.runPromise(
    call(status, {}).pipe(Effect.provide(engine))
  );
  const entry = answer.abilities.find((each) => each.reads.startsWith("web"));
  assert.ok(entry !== undefined);
  return entry;
};

await test("web that fetches this host's own addresses is not ready: allow_loopback must be off", async () => {
  const guarded = await webEntry(true);
  assert.equal(guarded.ready, true);
  const open = await webEntry(false);
  assert.equal(open.ready, false);
  assert.match(open.note, /allow_loopback/u);
  const silent = await webEntry("silent");
  assert.equal(silent.ready, false);
  assert.match(silent.note, /could not be asked/u);
});
