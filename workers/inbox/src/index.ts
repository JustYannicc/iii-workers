import "iii-effect/private";
import { Effect, Layer, Schedule } from "effect";
import { consolePage, layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { configuredAccess } from "./access.ts";
import { inbox } from "./functions.ts";
import { checkNamespace } from "./store.ts";

const worker = layer({
  connections: manifest.connections,
  description: "Questions for a person and what waits across agent sessions.",
  name: manifest.name,
  version: manifest.version,
});
const page = consolePage(new URL("../ui/dist/", import.meta.url));
const installed = Layer.unwrap(
  checkNamespace.pipe(
    Effect.retry({
      times: 4,
      while: (error) => error.reason === "unavailable",
      schedule: Schedule.spaced("1 second"),
    }),
    Effect.as(Layer.mergeAll(inbox, page))
  )
);
runMain(installed.pipe(Layer.provide(configuredAccess), Layer.provide(worker)));
