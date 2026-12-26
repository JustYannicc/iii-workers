// The SDK copies every function's input and output into the engine's traces, which anyone who
// can read traces sees. This worker returns what it reads from a person's account (what they
// watch and have saved), so it keeps payloads out.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { application } from "./functions.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Read Dropout's series, episodes and search, and My List and Continue Watching for connected accounts through watching.",
  name: manifest.name,
  version: manifest.version,
});

runMain(application.pipe(Layer.provide(settings.layer), Layer.provide(worker)));
