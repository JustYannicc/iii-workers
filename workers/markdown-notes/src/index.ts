// Keeps the notes out of the engine's traces before anything is served.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { binLayer, binned } from "./bin.ts";
import { explore } from "./explore.ts";
import { reads } from "./functions.ts";
import { records } from "./records.ts";
import { settings } from "./settings.ts";
import { sync } from "./sync.ts";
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

runMain(
  serve(...reads, ...explore, ...writes, ...records, ...binned, ...sync).pipe(
    Layer.merge(binLayer),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
