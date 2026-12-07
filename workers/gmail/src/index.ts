import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  getMessageLive,
  listLabelsLive,
  listMessagesLive,
} from "./messages.ts";
import { service } from "./service.ts";

const worker = layer({
  description:
    "Reads a person's Gmail messages and labels, for any Google account connected through signalbox-connect.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, and the description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(
    serve(listMessagesLive, getMessageLive, listLabelsLive),
    service.registered
  ).pipe(Layer.provide(worker))
);
