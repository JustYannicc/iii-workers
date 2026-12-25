// Keeps every function's input and output out of the engine's traces, before anything is served.
import "iii-effect/private";
import * as Layer from "effect/Layer";
import { consolePage, layer, runMain } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import manifest from "../package.json" with { type: "json" };
import { checkJob } from "./check-contract.ts";
import { checkerLive, takenOverAtStart } from "./check.ts";
import { SCOPE } from "./choices.ts";
import { registered } from "./connect.ts";
import { functions } from "./functions.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "AWS accounts through IAM Identity Center, with the account and role picker, production marks, AWS's managed MCP server on a person's word, and events for changed access, for a sign-in connected through Connect.",
  name: manifest.name,
  version: manifest.version,
});

const store = keyValueStore({ scope: SCOPE });

// The functions, the scheduled check and the take-over at start on their settings and iii's state,
// the console page, and the description connect needs, registered at start.
runMain(
  Layer.mergeAll(
    Layer.mergeAll(
      functions,
      checkJob.layer.pipe(Layer.provide(checkerLive)),
      takenOverAtStart
    ).pipe(Layer.provide(settings.layer), Layer.provide(store)),
    // Its page in iii's console: ui/build.mjs writes ui/dist, which pnpm pack-worker ships.
    consolePage(new URL("../ui/dist/", import.meta.url), {
      modules: ["page-body.js"],
    }),
    registered
  ).pipe(Layer.provide(worker))
);
