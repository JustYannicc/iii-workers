// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  createStickyNoteLive,
  createTextLive,
  describeStickyNoteLive,
  describeTextLive,
  getBoardLive,
  getItemLive,
  listBoardsLive,
  listItemsLive,
  readBoardLive,
} from "./functions.ts";
import { service } from "./service.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Miro boards and what is on them as functions, for any Miro account connected through the connect worker.",
  name: manifest.name,
  version: manifest.version,
});

const functions = serve(
  listBoardsLive,
  getBoardLive,
  readBoardLive,
  listItemsLive,
  getItemLive,
  createStickyNoteLive,
  describeStickyNoteLive,
  createTextLive,
  describeTextLive
);

// The functions, and the description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(functions, service.registered).pipe(Layer.provide(worker))
);
