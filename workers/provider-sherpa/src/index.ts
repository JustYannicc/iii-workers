import "iii-effect/private";
import { Duration, Effect, Layer, Schedule } from "effect";
import { layer, runMain, saidOnce, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { engineLive } from "./engine.ts";
import {
  modelProgressLive,
  modelsInstallLive,
  modelsListLive,
  modelsRemoveLive,
  onRouterReadyLive,
  refreshModelsLive,
  speakLive,
  transcribeLive,
  voicesLive,
} from "./handlers.ts";
import { Installs, installsLive } from "./install.ts";
import { followLive } from "./live.ts";
import { machineOf } from "./machine.ts";
import { followRouter, Router, routerLive } from "./router.ts";
import { settings } from "./settings.ts";
import { modelsLive } from "./store.ts";

// The worker's name is the package name; the engine address comes from III_URL.
const worker = layer({
  connections: manifest.connections,
  description: "Local speech on sherpa-onnx behind the model router.",
  name: manifest.name,
  version: manifest.version,
});

const machine = machineOf();

/** At start: declare to llm-router (it may come later; router::on-ready brings it back), and install what is missing. */
const atStart = Layer.effectDiscard(
  Effect.gen(function* startUp() {
    const router = yield* Router;
    const installs = yield* Installs;
    yield* router.declareSoon;
    // Until the stored settings are read, settings.get gives the defaults: installing from those
    // would fetch models a person turned off. So wait for them, a minute at most, in the background.
    yield* Effect.gen(function* installAtStart() {
      const loaded = yield* settings.loaded.pipe(
        Effect.repeat({
          schedule: Schedule.spaced(Duration.millis(250)),
          until: (read) => read,
        }),
        Effect.timeoutOption(Duration.minutes(1))
      );
      if (loaded._tag === "None") {
        yield* Effect.logWarning(
          "provider-sherpa: the stored settings were not read within a minute, so nothing is installed at start"
        );
        return;
      }
      for (const model of (yield* settings.get).installOnStart) {
        yield* installs
          .install(model, Duration.zero)
          .pipe(saidOnce(`provider-sherpa installing ${model} at start`));
      }
    }).pipe(Effect.forkScoped);
  })
);

const services = installsLive.pipe(
  Layer.provideMerge(routerLive),
  Layer.provideMerge(modelsLive(machine)),
  Layer.provideMerge(engineLive(machine))
);

runMain(
  Layer.mergeAll(
    serve(
      speakLive,
      transcribeLive,
      followLive,
      voicesLive,
      modelsListLive,
      modelsInstallLive,
      modelsRemoveLive,
      refreshModelsLive,
      onRouterReadyLive,
      modelProgressLive
    ),
    followRouter,
    atStart
  ).pipe(
    Layer.provide(services),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
