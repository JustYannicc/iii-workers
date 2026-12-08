import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  getGroupLive,
  getUserLive,
  listGroupsLive,
  listMembersLive,
  listUsersLive,
} from "./directory.ts";
import { service } from "./service.ts";

const worker = layer({
  description:
    "Reads a Google Workspace directory (users, groups and their members) for an administrator's Google account connected through signalbox-connect.",
  name: manifest.name,
  version: manifest.version,
});

export const functions = serve(
  listUsersLive,
  getUserLive,
  listGroupsLive,
  getGroupLive,
  listMembersLive
);

// The functions, and the description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(functions, service.registered).pipe(Layer.provide(worker))
);
