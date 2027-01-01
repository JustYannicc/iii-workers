import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { fetchLive } from "./door.ts";
import { onReadFinishedLive } from "./finished.ts";
import { hostLive } from "./host.ts";
import { readLive } from "./read.ts";
import { readingsLive } from "./readings.ts";
import { readingSession } from "./session.ts";
import { settings } from "./settings.ts";
import { statusLive } from "./status.ts";
import { storeLive } from "./store.ts";
import { upstreamLive } from "./upstream.ts";

// The worker's name is the package name; the engine address comes from III_URL, else the local default.
const worker = layer({
  connections: manifest.connections,
  description:
    "Reads a link and returns what it says as text: pages, PDFs, office files, video and audio, posts on X.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  serve(readLive, fetchLive, statusLive, onReadFinishedLive).pipe(
    Layer.provide([readingsLive, storeLive, upstreamLive]),
    Layer.provide([settings.layer, hostLive, readingSession.layer]),
    Layer.provide(worker)
  )
);
