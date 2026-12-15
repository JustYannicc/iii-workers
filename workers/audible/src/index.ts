// The SDK copies every function's input and output into the engine's traces, which anyone who
// can read traces sees. This worker returns a person's library and purchases, so it keeps
// payloads out, before anything is served.
import "iii-effect/private";
// Request paths are ids only: its paths go to web-sessions, which takes no params yet, and hold only Audible's ASINs and its own fixed endpoints.
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import manifest from "../package.json" with { type: "json" };
import { functions, spending } from "./functions.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { SCOPE, watch } from "./watch.ts";
import { websites } from "./web.ts";

const worker = layer({
  connections: manifest.connections,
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
    // The app's service, one Audible row in Connect signed in with Amazon, and the website's,
    // drawn on the same row.
    service.registered,
    websites
  ).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
