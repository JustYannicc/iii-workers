import "iii-effect/private";
import { isMainThread, parentPort, workerData } from "node:worker_threads";

import { Effect, Layer } from "effect";
import {
  hasManagedSettings,
  scheduledQuota,
  serveAvailability,
} from "gateway/managed";
import type { ManagedStartupReporter } from "gateway/managed";
import { runMain } from "iii-effect";

import type { observeWriter } from "./observe-writer.ts";
import { confirmTarget } from "./quota-database.ts";
import { requestRenewals } from "./quota-renewals.ts";
import { isQuotaInput } from "./quota.ts";
import { address } from "./setup/address.ts";
import { startPools } from "./start.ts";
import { poolsWorker, worker } from "./worker.ts";
import { runWriter } from "./writer-main.ts";

const services = (
  observe?: typeof observeWriter,
  report?: ManagedStartupReporter
) =>
  startPools(
    process.env,
    process.geteuid?.(),
    undefined,
    (door) => poolsWorker(door, new URL(import.meta.url), observe),
    undefined,
    report
  ).pipe(Layer.provide(worker));

if (isMainThread) {
  if (hasManagedSettings(process.env)) {
    runWriter(services);
  } else {
    runMain(services());
  }
} else if (parentPort && workerData === "team-availability") {
  serveAvailability(parentPort);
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
          confirmTarget(port),
          requestRenewals(port)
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
