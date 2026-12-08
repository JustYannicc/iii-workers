import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { agendaLive, freeBusyLive, listCalendarsLive } from "./agenda.ts";
import { createEventLive, getEventLive, respondLive } from "./events.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

const worker = layer({
  description:
    "Reads a person's Google Calendar agenda and availability across every connected Google account, creates events and answers invitations.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, and the description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(
    serve(
      agendaLive,
      listCalendarsLive,
      freeBusyLive,
      getEventLive,
      createEventLive,
      respondLive
    ).pipe(Layer.provide(settings.layer)),
    service.registered
  ).pipe(Layer.provide(worker))
);
