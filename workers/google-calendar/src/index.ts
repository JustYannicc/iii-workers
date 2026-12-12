// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { eventWatch } from "./event-watch.ts";
import { functions } from "./served.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

// The SDK copies every function's input and output into the engine's traces; a calendar's events
// are a person's own, so payloads stay out of them.
process.env.III_DISABLE_TRACE_PAYLOADS ??= "1";

const worker = layer({
  description:
    "A person's Google Calendar across every connected Google account, with the agenda and busy times, events with their recurrence and Meet links, invitations, calendars, sharing and settings.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, and the description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(
    Layer.mergeAll(functions, eventWatch.layer).pipe(
      Layer.provide(settings.layer)
    ),
    service.registered
  ).pipe(Layer.provide(worker))
);
