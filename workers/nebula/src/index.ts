// The SDK copies every function's input and output into the engine's traces, which anyone who
// can read traces sees. This worker returns what it reads from a person's account (what they
// watch, follow and have saved), so it keeps payloads out.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { WORKER_DESCRIPTION } from "./refusals.ts";
import { settings } from "./settings.ts";
import { live } from "./worker.ts";

const worker = layer({
  connections: manifest.connections,
  description: WORKER_DESCRIPTION,
  name: manifest.name,
  version: manifest.version,
});

runMain(live.pipe(Layer.provide(settings.layer), Layer.provide(worker)));
