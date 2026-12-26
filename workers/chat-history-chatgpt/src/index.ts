// A person's conversations pass through this worker on their way to the index: the SDK must not
// copy any function's input or output into the engine's traces. Set, not
// defaulted: an environment that says otherwise does not turn capture back on.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  describeLive,
  forgetExportsLive,
  importLive,
  onExportUploadedLive,
} from "./importer.ts";
import { settings } from "./settings.ts";
import { uploads } from "./uploads.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Brings your ChatGPT conversations into chat-history from ChatGPT's data export.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.mergeAll(
    serve(describeLive, importLive, forgetExportsLive, onExportUploadedLive),
    uploads
  ).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
