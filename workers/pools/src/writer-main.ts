import { Effect, Layer } from "effect";
import type { ManagedStartupReporter } from "gateway/managed";
import { runMain } from "iii-effect";
import {
  WriterLeaseUnavailable,
  WriterLifetime,
} from "iii-effect-adapters/pool-runtime";

import { observeWriter } from "./observe-writer.ts";
import { installStartupExit } from "./startup-refusal.ts";
import { writerWatchdog } from "./watchdog.ts";

// runMain waits for the signal publisher's final flush before exiting.
// Read the same latch synchronously on exit. Leave forced deadlines and
// a second interrupt alone. No I/O or second shutdown path here.
export const runWriter = (
  build: (
    observe: typeof observeWriter,
    report: ManagedStartupReporter
  ) => Layer.Layer<never, unknown>
) => {
  let declare: ((deadlineAt: number) => void) | undefined;
  const guard = writerWatchdog(
    Number(process.env.POOL_DRAIN_MS ?? 90_000),
    (code) => process.exit(code),
    (deadlineAt) => declare?.(deadlineAt)
  );
  process.on("SIGTERM", guard.shutdown);
  process.on("SIGINT", guard.shutdown);
  let faulted: (() => boolean) | undefined;
  const refusal = installStartupExit(() => faulted?.() ?? false);
  const observe: typeof observeWriter = (file) =>
    observeWriter(file).pipe(
      Effect.tap((signals) =>
        Effect.sync(() => {
          ({ faulted, declare } = signals);
        })
      )
    );
  let services: Layer.Layer<never, unknown>;
  try {
    services = build(observe, refusal.report);
  } catch (error) {
    const code = refusal.exitCode();
    if (code !== undefined) {
      process.exit(code);
    }
    throw error;
  }
  runMain(
    services.pipe(
      Layer.tapError((failure) =>
        failure instanceof WriterLeaseUnavailable
          ? Effect.sync(() => {
              refusal.report(73);
            })
          : Effect.void
      ),
      Layer.provide(Layer.succeed(WriterLifetime, guard))
    )
  );
};
