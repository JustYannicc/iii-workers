// The SDK copies every function's input and output into the engine's traces, which anyone who
// can read traces sees. This worker returns whom a person supports and what they pay, so it keeps
// payloads out.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { membershipEvents, forgetting } from "./follow.ts";
import { functionsLive } from "./functions.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { watchingLive } from "./watching.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "A patron's Patreon memberships, tiers and the creators they support, as functions and behind the watching layer.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, the watching layer's operations, the event and the poll that raises it every
// poll_minutes while something observes it, and the description connect needs, registered when the
// worker starts.
runMain(
  Layer.mergeAll(
    serve(...functionsLive, ...watchingLive),
    membershipEvents.layer,
    forgetting,
    service.registered
  ).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
