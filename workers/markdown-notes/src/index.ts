// Keeps the notes out of the engine's traces before anything is served.
import "iii-effect/private";
import { Layer } from "effect";
import { consolePage, layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { binLayer, binned } from "./bin.ts";
import { contentsLive } from "./contents.ts";
import { explore } from "./explore.ts";
import { reads } from "./functions.ts";
import { paged } from "./page.ts";
import { records } from "./records.ts";
import { settings } from "./settings.ts";
import { sync } from "./sync.ts";
import { folderLayer } from "./watching.ts";
import { writes } from "./writes.ts";

// The worker's name is the package name; the engine address comes from III_URL, else the local
// default. It runs where the vault's folder is, and needs the `git` binary (2.38 or later).
const worker = layer({
  connections: manifest.connections,
  description:
    "A folder of Markdown notes as a Git repository the engine holds, with search, links, tags, writes, history and sync with Obsidian on a person's devices.",
  name: manifest.name,
  version: manifest.version,
});

// Its page in iii's console: ui/build.mjs writes ui/dist, which pnpm pack-worker ships beside the code.
const page = consolePage(new URL("../ui/dist/", import.meta.url), {
  modules: ["page-body.js"],
});

runMain(
  serve(
    ...reads,
    contentsLive,
    ...explore,
    ...writes,
    ...records,
    ...binned,
    ...paged,
    ...sync
  ).pipe(
    Layer.merge(Layer.mergeAll(binLayer, folderLayer, page)),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
