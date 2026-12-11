// Keeps every function's input and output out of the engine's traces, before anything is served.
import "./private.ts";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { proofsLayer } from "./egress.ts";
import { functions } from "./functions.ts";
import { publicLayer, sessionPending } from "./http.ts";
import { paceLayer } from "./pace.ts";
import { settings } from "./settings.ts";

const worker = layer({
  description:
    "ASVZ's timetable, a member's enrolments, memberships and course registrations, enrolling and withdrawing at a person's pace, and events for followed lessons.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  functions.pipe(
    Layer.provide(
      Layer.mergeAll(publicLayer(), sessionPending, paceLayer(), proofsLayer())
    ),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
