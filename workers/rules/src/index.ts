// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { checkLive } from "./check.ts";
import { conversations } from "./conversations.ts";
import {
  countAnswerLive,
  countsKept,
  countsLive,
  hearingAnswers,
} from "./counts.ts";
import { decideLive, listLive, rulesLive } from "./decide.ts";
import { readOnlyMarks } from "./marks.ts";
import { settings } from "./settings.ts";

// The worker's name is the package name; the engine address comes from III_URL, else the local default.
// It serves no guard() of its own: it is what the guards ask.
const worker = layer({
  connections: manifest.connections,
  description:
    "Rules a person can read, answering continue, deny or hold for a call about to run, as the policy of approval-gate for agents and of the guard for everyone else.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.mergeAll(
    serve(
      decideLive,
      checkLive,
      countAnswerLive,
      countsLive,
      listLive,
      ...rulesLive
    ),
    hearingAnswers
  ).pipe(
    Layer.provide(
      Layer.mergeAll(settings.layer, readOnlyMarks, conversations, countsKept)
    ),
    Layer.provide(worker)
  )
);
