import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { getFileLive, listFilesLive, readFileLive } from "./files.ts";
import { searchFilesLive } from "./search.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

const worker = layer({
  description:
    "Finds and reads files in a person's Google Drive, across every Google account connected through signalbox-connect.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, and the description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(
    serve(listFilesLive, searchFilesLive, getFileLive, readFileLive).pipe(
      Layer.provide(settings.layer)
    ),
    service.registered
  ).pipe(Layer.provide(worker))
);
