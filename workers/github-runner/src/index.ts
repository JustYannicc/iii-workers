// First: a registration must never get into the engine's traces.
import "iii-effect/private";
import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { consolePage, layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  boardOf,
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
const options = {
  api: "https://api.github.com",
  label: operator.label,
  repositories: operator.repositories,
};

const worker = layer({
  connections: manifest.connections,
  description:
    "Runs the GitHub Actions jobs of your private repositories on your own machine, each in a fresh virtual machine.",
  name: manifest.name,
  version: manifest.version,
});

// Its page in iii's console: ui/build.mjs writes ui/dist, which pnpm pack-worker ships beside the code.
const page = consolePage(new URL("../ui/dist/", import.meta.url));

runMain(
  Layer.mergeAll(
    serve(statusLive, jobFinishedLive, statusChangedLive),
    jobsLive(options),
    page
  ).pipe(
    Layer.provide(boardOf(options)),
    Layer.provide([
      registrationsAt(operator.socket),
      machinesBy(operator.vm),
      FetchHttpClient.layer,
    ]),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
