import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { getDocumentLive, getTextLive } from "./read.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { handlers } from "./write.ts";

const worker = layer({
  description:
    "Reads, creates and edits a person's Google Docs, for any Google account connected through signalbox-connect.",
  name: manifest.name,
  version: manifest.version,
});

// The functions on their settings, and the description connect needs, registered when the worker
// starts.
runMain(
  Layer.mergeAll(
    serve(getDocumentLive, getTextLive, ...handlers).pipe(
      Layer.provide(settings.layer)
    ),
    service.registered
  ).pipe(Layer.provide(worker))
);
