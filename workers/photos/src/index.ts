import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  addLive,
  createAlbumLive,
  getLive,
  getOriginalLive,
  listAlbumsLive,
  listLibrariesLive,
  listLive,
  onAddedLive,
  searchLive,
  viewLive,
} from "./handlers.ts";
import { membersLive } from "./members.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "One photo library for every caller, whatever library is behind it.",
  name: manifest.name,
  version: manifest.version,
});

export const functions = serve(
  addLive,
  getLive,
  viewLive,
  getOriginalLive,
  listLive,
  searchLive,
  listAlbumsLive,
  createAlbumLive,
  listLibrariesLive,
  onAddedLive,
  ...membersLive
);

runMain(functions.pipe(Layer.provide(settings.layer), Layer.provide(worker)));
