// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Effect, Layer, Ref } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { hook, preCallLive, statusLive } from "./guard.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description: "Keeps every agent session away from the functions on its list.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.unwrap(
    Effect.gen(function* guard() {
      // Set once the harness has the hook; agent-guard::status reports it.
      const hooked = yield* Ref.make(false);
      return hook(hooked).pipe(
        Layer.provideMerge(serve(preCallLive, statusLive(hooked)))
      );
    })
  ).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
