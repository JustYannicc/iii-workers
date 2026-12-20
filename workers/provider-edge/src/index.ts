import "iii-effect/private";
import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { edgeLayer } from "./edge/client.ts";
import { microsoft } from "./edge/endpoint.ts";
import { voicesLive } from "./list-voices.ts";
import { routerLink } from "./router.ts";
import { settings } from "./settings.ts";
import { speakLive } from "./speak.ts";
import { voicesLayer } from "./voices.ts";

// The worker's name is the package name; the engine address comes from III_URL, else the local default.
const worker = layer({
  connections: manifest.connections,
  description:
    "Microsoft Edge's online read-aloud voices as a speech provider behind llm-router's router::speak.",
  name: manifest.name,
  version: manifest.version,
});

const edge = voicesLayer.pipe(
  Layer.provideMerge(edgeLayer),
  Layer.provide(microsoft),
  Layer.provide(FetchHttpClient.layer)
);

runMain(
  Layer.mergeAll(serve(speakLive, voicesLive), routerLink).pipe(
    Layer.provide(edge),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
