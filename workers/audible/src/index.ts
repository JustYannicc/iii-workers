import { Layer } from "effect";
import { layer, runMain } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import manifest from "../package.json" with { type: "json" };
import { functions, spending } from "./functions.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { SCOPE, watch } from "./watch.ts";
import { websites } from "./web.ts";

// The SDK copies every function's input and output into the engine's traces, which anyone who
// can read traces sees. This worker returns a person's library and purchases, so it keeps
// payloads out, before anything is served.
process.env.III_DISABLE_TRACE_PAYLOADS ??= "1";

const worker = layer({
  description:
    "A person's Audible library, listening progress, catalogue, wishlist, membership, credit balance, purchases and returns, playable copies of their books in storage, and events for new books and wishlist sales, for any Audible account connected through Connect.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.mergeAll(
    functions,
    spending,
    watch.layer.pipe(Layer.provide(keyValueStore({ scope: SCOPE }))),
    service.registered,
    websites
  ).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
