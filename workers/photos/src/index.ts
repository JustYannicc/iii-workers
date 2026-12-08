import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  createSessionLive,
  deleteSessionLive,
  getSessionLive,
  listMediaLive,
} from "./picker.ts";
import { service } from "./service.ts";

const worker = layer({
  description:
    "Lets a person pick photos and videos from Google Photos and reads what they picked, for any Google account connected through signalbox-connect.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, and the description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(
    serve(createSessionLive, getSessionLive, deleteSessionLive, listMediaLive),
    service.registered
  ).pipe(Layer.provide(worker))
);
