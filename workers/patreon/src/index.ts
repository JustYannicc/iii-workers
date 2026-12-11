import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  makeFollower,
  onMembershipLive,
  onPostLive,
  polling,
} from "./follow.ts";
import { functionsLive } from "./functions.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { watchingLive } from "./watching.ts";

// The SDK copies every function's input and output into the engine's traces, which anyone who
// can read traces sees. This worker returns whom a person supports and what they pay, so it keeps
// payloads out.
process.env.III_DISABLE_TRACE_PAYLOADS ??= "1";

const worker = layer({
  description:
    "A patron's Patreon memberships, tiers and the creators they support, as functions and behind the watching layer.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, the watching layer's operations, the events and the look that raises them every
// poll_minutes, and the description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(polling, service.registered).pipe(
    Layer.provideMerge(
      serve(
        ...functionsLive,
        ...watchingLive,
        makeFollower(),
        onMembershipLive,
        onPostLive
      )
    ),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
