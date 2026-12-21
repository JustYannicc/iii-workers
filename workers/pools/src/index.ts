import "iii-effect/private";
import { isMainThread, parentPort, workerData } from "node:worker_threads";

import { Effect, Layer } from "effect";
import { scheduledQuota } from "gateway/managed";
import { runMain } from "iii-effect";

import { confirmTarget } from "./quota-database.ts";
import { isQuotaInput } from "./quota.ts";
import { address } from "./setup/address.ts";
import { startPools } from "./start.ts";
import { poolsWorker, worker } from "./worker.ts";

if (isMainThread) {
  runMain(
    startPools(process.env, process.geteuid?.(), undefined, (door) =>
      poolsWorker(door, new URL(import.meta.url))
    ).pipe(Layer.provide(worker))
  );
} else if (parentPort) {
  const port = parentPort;
  const input: unknown = workerData;
  if (!isQuotaInput(input)) {
    throw new Error("Invalid quota sampler input");
  }
  Effect.runFork(
    Effect.try(() => address(input.databaseFile)).pipe(
      Effect.flatMap((database) =>
        scheduledQuota(
          input,
          (state) => {
            port.postMessage(state);
          },
          database,
          confirmTarget(port)
        )
      ),
      Effect.catch(() =>
        Effect.sync(() => {
          port.postMessage("database_unavailable");
        })
      )
    )
  );
}
