// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Effect, Layer, Ref, Semaphore } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { makeClasses, store } from "./classes.ts";
import { dailyUsageLive } from "./daily-usage.ts";
import type { Registry } from "./decide.ts";
import { hook, preCallLive, statusLive } from "./guard.ts";
import { holdServerLive, releaseServerLive } from "./held-servers.ts";
import { following, refreshLive } from "./registry.ts";
import { settings } from "./settings.ts";
import { classifyLive, functionsLive } from "./surface.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Keeps every agent session away from the functions on its list, and in mode default_deny from every function nobody classified for agents.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.unwrap(
    Effect.gen(function* guard() {
      // Set once the harness has the hook; agent-guard::status reports it.
      const hooked = yield* Ref.make(false);
      // The engine's functions and the person's choices: unset until both are read once.
      const registry = yield* Ref.make<Registry | undefined>(undefined);
      const classes = makeClasses();
      // One at a time: a load of the registry and the choices, or a person's choice.
      const lock = yield* Semaphore.make(1);
      return Layer.mergeAll(
        hook(hooked),
        following(registry, classes, lock)
      ).pipe(
        Layer.provideMerge(
          serve(
            preCallLive(registry, classes),
            statusLive(hooked, registry, classes),
            dailyUsageLive(registry),
            functionsLive(registry, classes),
            classifyLive(registry, classes, lock),
            holdServerLive(classes, lock),
            releaseServerLive(classes, lock),
            refreshLive(registry, classes, lock)
          )
        )
      );
    })
  ).pipe(
    Layer.provide(settings.layer),
    Layer.provide(store),
    Layer.provide(worker)
  )
);
