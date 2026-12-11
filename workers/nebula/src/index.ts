import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { nebulaLive, spending, watchingLive } from "./functions.ts";
import { settings } from "./settings.ts";

// The SDK copies every function's input and output into the engine's traces, which anyone who
// can read traces sees. This worker returns what it reads from a person's account (what they
// watch, follow and have saved), so it keeps payloads out.
process.env.III_DISABLE_TRACE_PAYLOADS ??= "1";

const worker = layer({
  description:
    "Nebula behind the watching layer: every function refuses with NotOffered, naming the web sessions route it needs.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.mergeAll(serve(...watchingLive, ...nebulaLive), spending).pipe(
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
