import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Withings sleep mats, scales and watches as functions, and the Withings source of the health worker, for any Withings account connected through the connect worker.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.mergeAll(functions, service.registered).pipe(
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
