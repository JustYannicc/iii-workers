import "iii-effect/private";
import { getHeapStatistics } from "node:v8";
import {
  isMainThread,
  parentPort,
  Worker,
  workerData,
} from "node:worker_threads";

import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { offlineForecast } from "./capacity-forecast.ts";
import { claudeWeeksLive } from "./claude-weeks-source.ts";
import {
  planLimits,
  isForecastData,
  runForecastThread,
} from "./forecast-thread.ts";
import type { ForecastData } from "./forecast-thread.ts";
import { runwayLive } from "./functions.ts";
import { gaugesLive } from "./gauges.ts";
import { limitsLive } from "./live-limits-source.ts";
import { planningStatusLive } from "./planning-status.ts";
import { monitoring } from "./runtime.ts";
import { requireServing, watchShutdown } from "./shutdown.ts";
import { offlineStatus } from "./status.ts";

// The thread gets only what the planner reads from the environment; an
// unset name stays unset rather than becoming the text "undefined".
const threadEnv = () =>
  Object.fromEntries(
    (["POOL_NAME", "POOL_WATCH_ALIAS_FILE"] as const).flatMap((name) => {
      const value = process.env[name];
      return value === undefined ? [] : [[name, value]];
    })
  );
const monitored = (config: string) => {
  const shutdown = watchShutdown();
  // Register before runMain, which owns interruption and both exit codes.
  process.once("SIGTERM", shutdown.begin);
  process.once("SIGINT", shutdown.begin);
  const spawn = (data: ForecastData) => {
    requireServing(shutdown.flag);
    return new Worker(new URL(import.meta.url), {
      env: threadEnv(),
      resourceLimits: planLimits,
      execArgv: [],
      workerData: { ...data, stopping: shutdown.flag },
    });
  };
  return monitoring(config, spawn, shutdown);
};

// This file is the worker and, started again as a thread, one planning
// read: one bundle holds both.
if (isMainThread) {
  const worker = layer({
    connections: manifest.connections,
    description:
      "Track shared model capacity, forecast shortfalls and report incidents.",
    name: manifest.name,
    version: manifest.version,
  });
  const config = process.env.POOL_WATCH_CONFIG_FILE;
  runMain(
    Layer.merge(
      serve(runwayLive),
      config === undefined
        ? Layer.mergeAll(
            serve(offlineStatus),
            serve(limitsLive()),
            serve(claudeWeeksLive()),
            serve(planningStatusLive()),
            serve(offlineForecast),
            serve(gaugesLive())
          )
        : monitored(config)
    ).pipe(Layer.provide(worker))
  );
} else {
  const data: unknown = workerData;
  if (isForecastData(data) && parentPort !== null) {
    // Parent V8 flags can override worker limits. Refuse before opening
    // PostgreSQL if the effective heap ceiling exceeds the allowance.
    const { maxOldGenerationSizeMb: old, maxYoungGenerationSizeMb: young } =
      planLimits;
    if (getHeapStatistics().heap_size_limit > (old + 3 * young) * 1024 * 1024) {
      parentPort.postMessage(
        { ok: false, reason: "size_limit", limit: "heap_flags" },
        []
      );
    } else {
      runForecastThread(data, parentPort);
    }
  }
}
