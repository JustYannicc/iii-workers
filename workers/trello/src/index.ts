// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { getMemberLive, listBoardsLive, listListsLive } from "./boards.ts";
import {
  createCardLive,
  createCommentLive,
  getCardLive,
  listCardsLive,
  updateCardLive,
} from "./cards.ts";
import { service } from "./service.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Trello boards, lists and cards as functions, for any Trello account connected through Connect.",
  name: manifest.name,
  version: manifest.version,
});

const functions = serve(
  getMemberLive,
  listBoardsLive,
  listListsLive,
  listCardsLive,
  getCardLive,
  createCardLive,
  updateCardLive,
  createCommentLive
);

// The functions, and the description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(functions, service.registered).pipe(Layer.provide(worker))
);
