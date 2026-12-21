import { Effect, Layer } from "effect";
import { runMain } from "iii-effect";
import { WriterLifetime } from "iii-effect-adapters/pool-runtime";

import { observeWriter } from "./observe-writer.ts";
import { writerFaultExit, writerWatchdog } from "./watchdog.ts";

// runMain waits for the signal publisher's final flush before exiting.
// Read the same latch synchronously on exit. Leave forced deadlines and
// a second interrupt alone. No I/O or second shutdown path here.
export const runWriter = (
  build: (observe: typeof observeWriter) => Layer.Layer<never, unknown>
) => {
  const guard = writerWatchdog(
    Number(process.env.POOL_DRAIN_MS ?? 90_000),
    (code) => process.exit(code)
  );
  process.on("SIGTERM", guard.shutdown);
  process.on("SIGINT", guard.shutdown);
  const services = build((file) =>
    observeWriter(file).pipe(
      Effect.tap((signals) =>
        Effect.sync(() => {
          process.once("exit", (code) => {
            if ((code === 1 || code === 0) && signals.faulted()) {
              process.exitCode = writerFaultExit;
            }
          });
        })
      )
    )
  );
  runMain(services.pipe(Layer.provide(Layer.succeed(WriterLifetime, guard))));
};
