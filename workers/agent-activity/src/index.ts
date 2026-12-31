import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { listLive } from "./list.ts";
import { settings } from "./settings.ts";
import { onTurnLive, turnsNoted, Unwritten } from "./turns.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "What the agents' chats did in a stretch of time, and what waits on the person.",
  name: manifest.name,
  version: manifest.version,
});

// The observers come after the function they call is served.
const functions = turnsNoted.pipe(
  Layer.provideMerge(serve(listLive, onTurnLive))
);

runMain(
  functions.pipe(
    Layer.provide(Layer.mergeAll(settings.layer, Unwritten.layer)),
    Layer.provide(worker)
  )
);
