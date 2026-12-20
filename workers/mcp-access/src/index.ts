import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { readLive } from "./read.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Read reviewed MCP tools on accounts the person has granted to agents.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  serve(readLive).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
