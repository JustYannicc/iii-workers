import "iii-effect/private";
import { Layer } from "effect";
import { consolePage, layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { inbox } from "./functions.ts";

const worker = layer({
  connections: manifest.connections,
  description: "Questions for a person and what waits across agent sessions.",
  name: manifest.name,
  version: manifest.version,
});
const page = consolePage(new URL("../ui/dist/", import.meta.url));
runMain(Layer.mergeAll(inbox, page).pipe(Layer.provide(worker)));
