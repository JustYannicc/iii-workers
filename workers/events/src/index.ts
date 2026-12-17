// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import path from "node:path";
import {
  isMainThread,
  parentPort,
  Worker,
  workerData,
} from "node:worker_threads";

import { Effect, Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { adminMode } from "./admin-record.ts";
import { countLive } from "./count.ts";
import { storeFile } from "./db.ts";
import { fieldsLive, searchLive, statusLive } from "./handlers.ts";
import { sessionLive } from "./session.ts";
import { settings } from "./settings.ts";
import { dataDir, storeAt } from "./store.ts";
import { isRecorderData, recorderThread, runRecorderThread } from "./thread.ts";

// This file is the worker and, started again as a thread, its recorder: one bundle holds both.
if (isMainThread) {
  // The worker's name is the package name; the engine address comes from III_URL, else the local default.
  const admin = adminMode(process.env) !== undefined;
  const worker = layer({
    telemetry: !admin,
    redactLocalEvents: admin,
    connections: manifest.connections,
    description: "Makes the engine's wide events searchable by any field.",
    name: manifest.name,
    version: manifest.version,
  });
  // The store and the recorder share one file, named by the environment (store.ts).
  const stored = Layer.unwrap(
    Effect.gen(function* inDataDir() {
      const dir = yield* dataDir;
      const file = admin
        ? path.resolve(dir, "admin-events.sqlite")
        : storeFile(dir);
      return Layer.merge(
        storeAt(file),
        recorderThread(
          (data) =>
            new Worker(new URL(import.meta.url), {
              execArgv: [],
              workerData: data,
            }),
          { file, name: manifest.name, version: manifest.version }
        )
      );
    }).pipe(Effect.orDie)
  );

  runMain(
    serve(searchLive, countLive, fieldsLive, sessionLive, statusLive).pipe(
      Layer.provide(stored),
      Layer.provide(settings.layer),
      Layer.provide(worker)
    )
  );
} else if (isRecorderData(workerData) && parentPort !== null) {
  runRecorderThread(workerData, parentPort);
}
