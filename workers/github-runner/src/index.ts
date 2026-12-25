// First: a registration must never get into the engine's traces.
import "iii-effect/private";
import { Effect, Layer, Result } from "effect";
import { FetchHttpClient } from "effect/http";
import { consolePage, layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { boardOf } from "./board.ts";
import {
  jobFinishedLive,
  jobsLive,
  statusChangedLive,
  statusLive,
} from "./jobs.ts";
import { readOperator } from "./operator.ts";
import { registrationsAt } from "./registration.ts";
import { settings } from "./settings.ts";
import { machinesBy } from "./vm.ts";

const operator = readOperator(process.env);

/** Without its environment the worker runs no job, and its page says what is missing. */
const work = Result.match(operator, {
  onFailure: ({ problem }) =>
    Layer.mergeAll(
      serve(statusLive, jobFinishedLive, statusChangedLive),
      Layer.effectDiscard(Effect.logWarning(`no job can run here: ${problem}`))
    ).pipe(Layer.provide(boardOf({ label: "iii", problem, repositories: [] }))),
  onSuccess: ({ label, repositories, socket, vm }) => {
    const options = { api: "https://api.github.com", label, repositories };
    return Layer.mergeAll(
      serve(statusLive, jobFinishedLive, statusChangedLive),
      jobsLive(options)
    ).pipe(
      Layer.provide(boardOf(options)),
      Layer.provide([
        registrationsAt(socket),
        machinesBy(vm),
        FetchHttpClient.layer,
      ])
    );
  },
});

const worker = layer({
  connections: manifest.connections,
  description:
    "Runs the GitHub Actions jobs of your private repositories on your own machine, each in a fresh virtual machine.",
  name: manifest.name,
  version: manifest.version,
});

// Its page in iii's console: ui/build.mjs writes ui/dist, which pnpm pack-worker ships beside the code.
const page = consolePage(new URL("../ui/dist/", import.meta.url), {
  modules: ["page-body.js"],
});

runMain(
  Layer.mergeAll(work, page).pipe(
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
