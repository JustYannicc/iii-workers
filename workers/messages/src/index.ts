// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { RateLimiter } from "effect/persistence";
import { layer, runMain, serve } from "iii-effect";
import * as RateLimiterStore from "iii-effect-adapters/rate-limiter-store";

import manifest from "../package.json" with { type: "json" };
import { bucketsFromEnvironment } from "./environment.ts";
import { functions } from "./functions.ts";
import { ownChatsFromEnvironment } from "./own.ts";
import { settings } from "./settings.ts";
import { sweep } from "./sweep.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "One door to a person's own chats on every network, with each network a backend behind it.",
  name: manifest.name,
  version: manifest.version,
});

// The pace of writes is counted in iii's state worker, so a restart does not reset it.
const pace = RateLimiter.layer.pipe(
  Layer.provide(RateLimiterStore.layer({ scope: "messages.pace" }))
);

// The hourly sweep of received files runs on iii's cron (sweep.ts).
runMain(
  Layer.mergeAll(serve(...functions), sweep.layer).pipe(
    Layer.provide(pace),
    Layer.provide(ownChatsFromEnvironment),
    Layer.provide(bucketsFromEnvironment),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
