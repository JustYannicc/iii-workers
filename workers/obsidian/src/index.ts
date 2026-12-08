import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { settings } from "./settings.ts";

// The worker's name is the package name; the engine address comes from III_URL, else the local
// default. It must run on a machine that has the notes folder: the folder setting names it.
const worker = layer({
  description:
    "A folder of Markdown notes, such as an Obsidian vault, to search, read, follow links in and write to.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  serve(...functions).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
