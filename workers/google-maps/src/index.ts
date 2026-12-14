// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { airQuality, geocoding, places, routes, weather } from "./service.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Everything a person does in Google Maps as functions: places, reviews, photos, addresses, routes, weather and air quality through the Maps Platform API, the rest named with its route.",
  name: manifest.name,
  version: manifest.version,
});

// The functions on the worker's settings, and the five services connect needs, registered when
// the worker starts.
runMain(
  Layer.mergeAll(
    functions.pipe(Layer.provide(settings.layer)),
    geocoding.registered,
    places.registered,
    routes.registered,
    weather.registered,
    airQuality.registered
  ).pipe(Layer.provide(worker))
);
