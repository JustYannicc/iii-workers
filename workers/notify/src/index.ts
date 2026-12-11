import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { notifyLive } from "./send.ts";
import { settings } from "./settings.ts";

// What it is told to say may be private; the SDK would copy it into the engine's traces.
process.env.III_DISABLE_TRACE_PAYLOADS ??= "1";

const worker = layer({
  description:
    "Tells the person something on a chat they already read, with a title, a body, how urgent it is, a link and actions.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  serve(notifyLive).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
