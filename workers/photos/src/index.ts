import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  addLive,
  addToAlbumLive,
  createAlbumLive,
  getLive,
  listAlbumsLive,
  listLibrariesLive,
  listLive,
  onAddedLive,
  removeFromAlbumLive,
  searchLive,
} from "./handlers.ts";
import { lookLive } from "./look.ts";
import { plannedLive } from "./planned.ts";
import { settings } from "./settings.ts";
import { watching } from "./watch.ts";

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
  listLive,
  searchLive,
  listAlbumsLive,
  createAlbumLive,
  addToAlbumLive,
  removeFromAlbumLive,
  listLibrariesLive,
  lookLive,
  onAddedLive,
  ...plannedLive
);

runMain(
  Layer.mergeAll(functions, watching).pipe(
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
