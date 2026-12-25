// Keeps every function's input and output out of the engine's traces: they hold the person's words.
import "iii-effect/private";
import { Layer } from "effect";
import { consolePage, layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  addLive,
  approveLive,
  importLive,
  listLive,
  lookupLive,
  onChangeLive,
  removeLive,
  usedLive,
} from "./handlers.ts";

// The worker's name is the package name; the engine address comes from III_URL, else the local default.
const worker = layer({
  connections: manifest.connections,
  description:
    "One list of a person's own words - spellings, the mishearings they replace and how to say them - shared by dictation, spelling checks and speech.",
  name: manifest.name,
  version: manifest.version,
});

// Its page in iii's console: ui/build.mjs writes ui/dist, which pnpm pack-worker ships beside the code.
const page = consolePage(new URL("../ui/dist/", import.meta.url), {
  modules: ["page-body.js"],
});

runMain(
  Layer.mergeAll(
    serve(
      listLive,
      lookupLive,
      addLive,
      approveLive,
      removeLive,
      usedLive,
      importLive,
      onChangeLive
    ),
    page
  ).pipe(Layer.provide(worker))
);
