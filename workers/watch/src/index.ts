import "iii-effect/private";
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
import { isForecastData, runForecastThread } from "./forecast-thread.ts";
import type { ForecastData } from "./forecast-thread.ts";
import { runwayLive } from "./functions.ts";
import { monitoring } from "./runtime.ts";
import { offlineStatus } from "./status.ts";

// The thread gets only what the planner reads from the environment.
const spawn = (data: ForecastData) =>
  new Worker(new URL(import.meta.url), {
    env: {
      POOL_NAME: process.env.POOL_NAME,
      POOL_WATCH_ALIAS_FILE: process.env.POOL_WATCH_ALIAS_FILE,
    },
    execArgv: [],
    workerData: data,
  });

// This file is the worker and, started again as a thread, one forecast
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
        ? Layer.merge(serve(offlineStatus), serve(offlineForecast))
        : monitoring(config, spawn)
    ).pipe(Layer.provide(worker))
  );
} else {
  const data: unknown = workerData;
  if (isForecastData(data) && parentPort !== null) {
    runForecastThread(data, parentPort);
  }
}
