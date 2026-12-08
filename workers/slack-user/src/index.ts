import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  addReactionLive,
  listMessagesLive,
  listRepliesLive,
  messagePermalinkLive,
  postMessageLive,
  searchMessagesLive,
} from "./messages.ts";
import {
  findUserLive,
  getConversationLive,
  getUserLive,
  listConversationsLive,
  listUsersLive,
} from "./people.ts";
import { service } from "./service.ts";

const worker = layer({
  description:
    "Slack as the person who signed in, to search, read and post messages in any Slack workspace connected through signalbox-connect.",
  name: manifest.name,
  version: manifest.version,
});

const functions = serve(
  searchMessagesLive,
  listMessagesLive,
  listRepliesLive,
  postMessageLive,
  messagePermalinkLive,
  addReactionLive,
  listConversationsLive,
  getConversationLive,
  getUserLive,
  listUsersLive,
  findUserLive
);

// The functions, and the description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(functions, service.registered).pipe(Layer.provide(worker))
);
