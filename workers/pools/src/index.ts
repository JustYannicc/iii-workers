import "iii-effect/private";
import { isMainThread, parentPort, workerData } from "node:worker_threads";

import { Effect, Layer } from "effect";
import { hasManagedSettings, scheduledQuota } from "gateway/managed";
import { runMain } from "iii-effect";
import { WriterLifetime } from "iii-effect-adapters/pool-runtime";

import { confirmTarget } from "./quota-database.ts";
import { requestRenewals } from "./quota-renewals.ts";
import { isQuotaInput } from "./quota.ts";
import { address } from "./setup/address.ts";
import { startPools } from "./start.ts";
import { installStartupExit } from "./startup-refusal.ts";
import { writerWatchdog } from "./watchdog.ts";
import { poolsWorker, worker } from "./worker.ts";

if (isMainThread) {
  const managed = hasManagedSettings(process.env);
  const refusal = managed ? installStartupExit() : undefined;
  let services: Layer.Layer<never, unknown>;
  try {
    services = startPools(
      process.env,
      process.geteuid?.(),
      undefined,
      (door) => poolsWorker(door, new URL(import.meta.url)),
      undefined,
      refusal?.report
    ).pipe(Layer.provide(worker));
  } catch (error) {
    const code = refusal?.exitCode();
    if (code !== undefined) {
      process.exit(code);
    }
    throw error;
  }
  if (managed) {
    const guard = writerWatchdog(
      Number(process.env.POOL_DRAIN_MS ?? 90_000),
      (code) => process.exit(code)
    );
    process.on("SIGTERM", guard.shutdown);
    process.on("SIGINT", guard.shutdown);
    runMain(services.pipe(Layer.provide(Layer.succeed(WriterLifetime, guard))));
  } else {
    runMain(services);
  }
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
