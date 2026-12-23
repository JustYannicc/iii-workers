// A person's threads pass through this worker: the SDK must not copy any function's input or
// output into the engine's traces.
import "iii-effect/private";
import { Effect, Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";
import { resolveSecret } from "iii-effect-adapters/secrets";

import manifest from "../package.json" with { type: "json" };
import { settings } from "./settings.ts";
import { socketAddress } from "./t3/address.ts";
import { t3Layer } from "./t3/t3.ts";
import { projectsLive, startLive, statusLive, threadsLive } from "./threads.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Reads T3 Code's projects and threads and starts threads in it, for any caller in iii.",
  name: manifest.name,
  version: manifest.version,
});

// Read again for every connection, so a new token counts without a restart.
const t3 = t3Layer({
  address: socketAddress(process.env.T3_CODE_URL),
  token: settings.get.pipe(Effect.flatMap(({ token }) => resolveSecret(token))),
});

runMain(
  serve(statusLive, projectsLive, threadsLive, startLive).pipe(
    Layer.provide(t3),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
