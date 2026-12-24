// What a tool prints is the person's own, so it stays out of the engine's traces.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { boxesLive } from "./box.ts";
import {
  describeRunLive,
  listToolsLive,
  readLive,
  runLive,
  toolsInUseLive,
} from "./functions.ts";
import { hostLive } from "./host.ts";
import { slotsLive } from "./running.ts";
import { settings } from "./settings.ts";
import { checkToolsLive, knownLive, tryingLive } from "./trying.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Runs vendors' own command-line tools as accounts already connected in iii, without giving a tool the sign-in.",
  name: manifest.name,
  version: manifest.version,
});

const machine = Layer.mergeAll(boxesLive, slotsLive).pipe(
  Layer.provide(hostLive)
);

runMain(
  tryingLive.pipe(
    Layer.provideMerge(
      serve(
        checkToolsLive,
        describeRunLive,
        listToolsLive,
        readLive,
        runLive,
        toolsInUseLive
      )
    ),
    Layer.provide(knownLive),
    Layer.provide(machine),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
