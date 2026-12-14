import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Withings sleep mats, scales and watches as functions, and the Withings source of the health worker, for any Withings account connected through the connect worker.",
  name: manifest.name,
  version: manifest.version,
});

// The functions on their settings. The service description is not registered with connect:
// connect cannot make Withings' token request nor read who signed in from its answer (README,
// "Needs from Connect"), so it offers no Withings sign-in, and every function says why (SignIn in
// service.ts).
runMain(functions.pipe(Layer.provide(settings.layer), Layer.provide(worker)));
