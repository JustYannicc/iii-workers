// Proof on the engine in III_URL: the spotify worker's functions, served by the worker named
// spotify, reach a stand-in Spotify through the real connect, after a sign-in with an
// operator's app done the way a browser does it.
//   node --env-file=.env workers/spotify/live/proof.ts          the proof, then clean up
//   node --env-file=.env workers/spotify/live/proof.ts hold     the same, then wait for Ctrl-C so
//                                                                `pnpm call spotify::…` can be tried
// It starts the stand-in on loopback (live/fake-spotify.ts), connect as a child process,
// and the worker in this process with its description pointed at the stand-in. It refuses to run
// while another connect or spotify is connected to the engine. At the end it removes
// what it added: the account and its sign-in, the operator app, the client secret, and connect's
// records of the service. Nothing reaches the real Spotify.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, existsSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  callbackPage,
  listServices,
  removeAccount,
  setClient,
  startPage,
} from "connect/contracts";
import { defineService } from "connect/service";
import { Effect, Layer, Schedule } from "effect";
import { call, layer } from "iii-effect";
import { stateKeys, stateTake } from "iii-effect/state";

import {
  addPlaylistItems,
  addToQueue,
  createPlaylist,
  getPlayback,
  getQueue,
  listDevices,
  listPlaylistItems,
  listPlaylists,
  pause,
  play,
  removePlaylist,
  removePlaylistItems,
  reorderPlaylistItems,
  search,
  shuffle,
  volume,
} from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { spotify } from "../src/service.ts";
import {
  secretsDelete,
  secretsList,
  secretsSet,
  workersList,
} from "./contracts.ts";
import { CLIENT_ID, startFakeSpotify } from "./fake-spotify.ts";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const ACCOUNT = "proof";
const SECRET = "SPOTIFY_PROOF_CLIENT_SECRET";
const hold = process.argv[2] === "hold";
const failures: string[] = [];

const check = (label: string, ok: boolean, detail: unknown = "") =>
  Effect.sync(() => {
    const shown = typeof detail === "string" ? detail : JSON.stringify(detail);
    console.log(
      `${ok ? "ok  " : "FAIL"} ${label}${shown === "" ? "" : `: ${shown}`}`
    );
    if (!ok) {
      failures.push(label);
    }
  });

const fake = await startFakeSpotify();
console.log(`stand-in Spotify at ${fake.base}`);

// The worker's own description, pointed at the stand-in; everything else is as shipped.
const standIn = defineService({
  ...spotify,
  api: { base_url: fake.base },
  auth: { ...spotify.auth, issuer: fake.base },
});

const logFile = path.join(tmpdir(), `spotify-proof-connect-${process.pid}.log`);

const SCOPES = [
  "connect.services",
  "connect.accounts",
  "connect.defaults",
  "connect.clients",
  "connect.operator-clients",
  "connect.service-owners",
];
const keysIn = (scope: string) =>
  call(stateKeys, { scope }).pipe(
    Effect.map(({ keys }) => keys.map((key) => `${scope} ${key}`)),
    Effect.orElseSucceed((): string[] => [])
  );
const keysNow = Effect.all(SCOPES.map(keysIn), {
  concurrency: "unbounded",
}).pipe(Effect.map((all) => new Set(all.flat())));

// Before anything registers: no other connect or spotify on the engine, and no Spotify records
// in connect's state, since the proof replaces the service's description and app.
const preflight = Effect.gen(function* preflight() {
  const { workers } = yield* call(workersList, {});
  const busy = workers.flatMap((w) =>
    w.name === "connect" || w.name === "spotify" ? [w.name] : []
  );
  if (busy.length > 0) {
    return yield* Effect.fail(
      `already on the engine: ${busy.join(", ")}; not running beside it`
    );
  }
  // The proof replaces connect's Spotify description and app; never where real ones are kept.
  const kept = [...(yield* keysNow)].filter((entry) =>
    entry.includes("spotify")
  );
  if (kept.length > 0) {
    return yield* Effect.fail(
      `connect already keeps Spotify records (${kept.join(", ")}); not overwriting them`
    );
  }
});

// Connect, started here, once the engine has no other connect or spotify to clash with.
const startConnect = Effect.gen(function* startConnect() {
  const out = openSync(logFile, "w");
  const connect = spawn(process.execPath, ["workers/connect/src/index.ts"], {
    cwd: ROOT,
    env: process.env,
    stdio: ["ignore", out, out],
  });
  closeSync(out);
  // Waited on from the start, so a connect that already exited does not hang the finalizer.
  const exited = once(connect, "exit");
  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      connect.kill("SIGTERM");
      await exited;
    })
  );

  yield* call(listServices, {}).pipe(
    Effect.flatMap(({ services }) =>
      services.some((s) => s.id === "spotify")
        ? Effect.void
        : Effect.fail("spotify not registered yet")
    ),
    Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 })
  );
  yield* check("connect took the worker's description", true);
});

// The operator's app, then a sign-in as a browser does it: open the start link, follow the
// service's redirect, land on the callback.
const signIn = Effect.gen(function* signIn() {
  yield* call(secretsSet, {
    consumers: ["connect"],
    name: SECRET,
    value: fake.clientSecret,
  });
  const client = yield* call(setClient, {
    client_id: CLIENT_ID,
    client_secret: `secret://${SECRET}`,
    service: "spotify",
  });
  yield* check("the operator's app is set", true, client);

  const started = yield* call(startPage, {
    headers: {},
    query_params: { account: ACCOUNT, service: "spotify" },
  });
  const authorize = started.headers.location ?? "";
  yield* check(
    "the sign-in starts at the stand-in's consent page",
    started.status_code === 302 &&
      authorize.startsWith(`${fake.base}/authorize`),
    started.status_code
  );
  const asked = new URL(authorize).searchParams.get("scope")?.split(" ") ?? [];
  const wanted = [...spotify.auth.scopes, ...(spotify.auth.more_scopes ?? [])];
  yield* check(
    "it asks for the worker's scopes and no more",
    asked.length === wanted.length && wanted.every((s) => asked.includes(s)),
    asked
  );
  const consent = yield* Effect.promise(
    async () => await fetch(authorize, { redirect: "manual" })
  );
  const back = new URL(consent.headers.get("location") ?? "");
  const finished = yield* call(callbackPage, {
    headers: {},
    query_params: Object.fromEntries(back.searchParams),
  });
  yield* check(
    "connect finished the sign-in",
    finished.status_code === 200,
    finished.status_code
  );
});

// The playlist functions, called through the engine. Returns the playlist made.
const playlistSteps = Effect.gen(function* playlistSteps() {
  const found = yield* call(search, { account: ACCOUNT, query: "proof" });
  yield* check(
    "search",
    (found.tracks?.length ?? 0) > 0,
    found.tracks?.map((t) => t.uri)
  );

  const made = yield* call(createPlaylist, {
    account: ACCOUNT,
    description: "made by the proof",
    name: "Proof playlist",
  });
  yield* check(
    "create a playlist, private",
    made.public === false && made.items_total === 0,
    made.id
  );
  yield* call(addPlaylistItems, {
    account: ACCOUNT,
    id: made.id,
    uris: [
      "spotify:track:t1",
      "https://open.spotify.com/track/t2?si=proof",
      "spotify:track:t3",
    ],
  });
  const order = (id: string) =>
    call(listPlaylistItems, { account: ACCOUNT, id }).pipe(
      Effect.map(({ items }) => items.map((i) => i.item?.uri ?? null))
    );
  const added = yield* order(made.id);
  yield* check(
    "add three, one of them by link",
    added.join(",") === "spotify:track:t1,spotify:track:t2,spotify:track:t3",
    added
  );
  yield* call(reorderPlaylistItems, {
    account: ACCOUNT,
    id: made.id,
    insert_before: 0,
    range_start: 2,
  });
  const moved = yield* order(made.id);
  yield* check(
    "reorder: the last goes first",
    moved.join(",") === "spotify:track:t3,spotify:track:t1,spotify:track:t2",
    moved
  );
  yield* call(removePlaylistItems, {
    account: ACCOUNT,
    id: made.id,
    uris: ["spotify:track:t1"],
  });
  const left = yield* order(made.id);
  yield* check(
    "remove one item",
    left.join(",") === "spotify:track:t3,spotify:track:t2",
    left
  );
  return made.id;
});

const playbackSteps = (playlist: string) =>
  Effect.gen(function* playback() {
    const idle = yield* call(getPlayback, { account: ACCOUNT });
    yield* check("nothing playing is playback null", idle.playback === null);
    const refused = yield* call(pause, { account: ACCOUNT }).pipe(
      Effect.flip,
      Effect.mapError(() => "a command with no active device was taken")
    );
    yield* check(
      "a command with no active device is refused with its status, never Spotify's words",
      refused._tag === "ServiceRefused" &&
        refused.status === 404 &&
        !refused.message.includes("No active device"),
      refused.message
    );
    const { devices } = yield* call(listDevices, { account: ACCOUNT });
    const speaker = devices[0]?.id ?? "";
    yield* check(
      "devices",
      speaker !== "",
      devices.map((d) => d.name)
    );
    yield* call(play, {
      account: ACCOUNT,
      context_uri: `https://open.spotify.com/playlist/${playlist}`,
      device_id: speaker,
      offset: { position: 1 },
    });
    yield* call(shuffle, { account: ACCOUNT, on: true });
    yield* call(volume, { account: ACCOUNT, device_id: speaker, percent: 55 });
    yield* call(addToQueue, { account: ACCOUNT, uri: "spotify:track:t4" });
    const playing = yield* call(getPlayback, { account: ACCOUNT });
    yield* check(
      "play the playlist from its second item on the speaker, shuffled, at 55",
      playing.playback?.is_playing === true &&
        playing.playback.item?.uri === "spotify:track:t2" &&
        playing.playback.context?.uri === `spotify:playlist:${playlist}` &&
        playing.playback.shuffle &&
        playing.playback.device.volume_percent === 55,
      playing.playback
    );
    const queue = yield* call(getQueue, { account: ACCOUNT });
    yield* check(
      "queue",
      queue.queue.at(-1)?.uri === "spotify:track:t4",
      queue.queue.map((i) => i.uri)
    );
    yield* call(pause, { account: ACCOUNT });
    const paused = yield* call(getPlayback, { account: ACCOUNT });
    yield* check("pause", paused.playback?.is_playing === false);
  });

const finish = (playlist: string) =>
  Effect.gen(function* finishing() {
    if (hold) {
      console.log(
        `\nholding: try pnpm call spotify::playlists::list '{"account":"${ACCOUNT}"}' (playlist ${playlist}); Ctrl-C to clean up`
      );
      yield* Effect.promise(async () => {
        await once(process, "SIGINT");
      });
    }

    yield* call(removePlaylist, { account: ACCOUNT, id: playlist });
    const after = yield* call(listPlaylists, { account: ACCOUNT });
    yield* check(
      "remove the playlist from the library",
      after.playlists.every((p) => p.id !== playlist),
      after.total
    );
    yield* check(
      "only Web API paths were called with the account's token",
      fake.calls.every((c) => / \/v1\//u.test(c)),
      fake.calls.length
    );
  });

const program = Effect.gen(function* proof() {
  yield* startConnect;
  yield* signIn;
  const playlist = yield* playlistSteps;
  yield* playbackSteps(playlist);
  yield* finish(playlist);
});

// Only what appeared while the proof ran, and only what names spotify.
const cleanup = (before: ReadonlySet<string>) =>
  Effect.gen(function* cleanUp() {
    yield* call(removeAccount, { account: ACCOUNT, service: "spotify" }).pipe(
      Effect.ignore
    );
    yield* call(secretsDelete, { name: SECRET }).pipe(Effect.ignore);
    for (const entry of yield* keysNow) {
      const [scope = "", key = ""] = entry.split(" ");
      if (!before.has(entry) && key.includes("spotify")) {
        yield* call(stateTake, { key, scope });
        console.log(`removed ${scope} ${key}`);
      }
    }
    const left = [...(yield* keysNow)].filter((entry) => !before.has(entry));
    yield* check(
      "no record of the proof is left in connect's state",
      left.length === 0,
      left
    );
    const secrets = JSON.stringify(
      yield* call(secretsList, {}).pipe(Effect.orElseSucceed(() => ""))
    );
    yield* check(
      "no secret of the proof is left",
      !secrets.includes(SECRET) &&
        !secrets.includes(`connect.spotify.${ACCOUNT}`)
    );
  });

const worker = layer({
  description: "Spotify, pointed at a local stand-in for a proof.",
  name: "spotify",
  version: "0.0.0-proof",
});

const ready = await Effect.runPromise(
  preflight.pipe(
    Effect.as(true),
    Effect.catch((error) =>
      check(
        "the engine is free for the proof",
        false,
        typeof error === "string" ? error : error.message
      ).pipe(Effect.as(false))
    ),
    Effect.provide(
      layer({
        description: "Checks the engine before the spotify proof.",
        name: "spotify-proof-preflight",
        version: "0.0.0-proof",
      })
    )
  )
);

if (ready) {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* run() {
        const before = yield* keysNow;
        yield* program.pipe(
          Effect.catch((error) =>
            check(
              "the proof ran to the end",
              false,
              typeof error === "string" ? error : error.message
            )
          ),
          Effect.ensuring(cleanup(before).pipe(Effect.ignore))
        );
      })
    ).pipe(
      Effect.provide(
        Layer.mergeAll(functions, standIn.registered).pipe(
          Layer.provideMerge(worker)
        )
      )
    )
  );

  // Empty when the proof stopped before connect was started.
}

const output = existsSync(logFile) ? readFileSync(logFile, "utf-8") : "";
const leaked = [fake.clientSecret, ...fake.tokens()].filter((t) =>
  output.includes(t)
);
console.log(
  `${leaked.length === 0 ? "ok  " : "FAIL"} connect's ${output.split("\n").length} lines of output name no token or secret`
);
rmSync(logFile, { force: true });
await fake.close();
if (failures.length > 0 || leaked.length > 0) {
  console.log(`\n${failures.length + (leaked.length > 0 ? 1 : 0)} failed`);
  process.exitCode = 1;
}
