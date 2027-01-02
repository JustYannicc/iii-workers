// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { attachmentsLive } from "./attachments.ts";
import { boardChangesLive } from "./board-changes.ts";
import { boardMembersLive } from "./board-members.ts";
import { boardSharingLive } from "./board-sharing.ts";
import { getMemberLive, listBoardsLive, listListsLive } from "./boards.ts";
import { cardChangesLive } from "./card-changes.ts";
import { cardWatching } from "./card-watch.ts";
import {
  createCardLive,
  getCardLive,
  listCardsLive,
  updateCardLive,
} from "./cards.ts";
import { checkItemsLive } from "./check-items.ts";
import { checklistsLive } from "./checklists.ts";
import { commentsLive } from "./comments.ts";
import { events } from "./events.ts";
import { findingLive } from "./find.ts";
import { labelsLive } from "./labels.ts";
import { listChangesLive } from "./list-changes.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Trello boards, lists, cards and what is on them as functions, for any Trello account connected through Connect.",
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
  ...boardChangesLive,
  ...boardMembersLive,
  ...boardSharingLive,
  ...listChangesLive,
  ...cardChangesLive,
  ...checklistsLive,
  ...checkItemsLive,
  ...commentsLive,
  ...labelsLive,
  ...attachmentsLive,
  ...findingLive
);

// The functions, the event on its settings, and the description connect needs, registered at start.
runMain(
  Layer.mergeAll(
    functions,
    events,
    cardWatching.layer,
    service.registered
  ).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
