import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  downloadFileLive,
  getFileLive,
  listFilesLive,
  readFileLive,
} from "./files.ts";
import { service } from "./service.ts";

const worker = layer({
  description:
    "Finds and reads files in a person's Google Drive, for any Google account connected through signalbox-connect.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, and the description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(
    serve(listFilesLive, getFileLive, readFileLive, downloadFileLive),
    service.registered
  ).pipe(Layer.provide(worker))
);
