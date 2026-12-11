import { Layer } from "effect";
import { RateLimiter } from "effect/persistence";
import { layer, runMain, serve } from "iii-effect";
import * as RateLimiterStore from "iii-effect-adapters/rate-limiter-store";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { ownChatsFromEnvironment } from "./own.ts";
import { settings } from "./settings.ts";

// Every answer holds a person's chats and other people's messages. The SDK would copy each
// function's input and output into the engine's traces, which anyone who can read traces sees.
process.env.III_DISABLE_TRACE_PAYLOADS ??= "1";

const worker = layer({
  description:
    "One door to a person's own chats on every network, with each network a backend behind it.",
  name: manifest.name,
  version: manifest.version,
});

// The pace of writes is counted in iii's state worker, so a restart does not reset it.
const pace = RateLimiter.layer.pipe(
  Layer.provide(RateLimiterStore.layer({ scope: "messages.pace" }))
);

runMain(
  serve(...functions).pipe(
    Layer.provide(pace),
    Layer.provide(ownChatsFromEnvironment),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
