// A real worker teardown without an engine or a database.
import { Effect, Layer } from "effect";
import { WriterLifetime } from "iii-effect-adapters/pool-runtime";

import { runWriter } from "../src/writer-main.ts";

runWriter((observeWriter) =>
  Layer.effectDiscard(
    Effect.gen(function* exercise() {
      const signals = yield* observeWriter(process.env.POOLS_OPERATOR_HEALTH);
      signals.generation(7);
      signals.record("scheduled_inventory_available");
      const action = process.argv.at(2);
      const lifetime = yield* WriterLifetime;
      if (action === "declared-deadline") {
        lifetime?.confirmed(25_000);
        lifetime?.confirmed(2000);
        return yield* Effect.never;
      }
      if (action === "force-stop" || action === "fault-then-force-stop") {
        if (action === "fault-then-force-stop") {
          signals.fault("admission_deadline");
          lifetime?.fault();
        }
        // Send the second signal only once TERM has started the drain.
        yield* Effect.addFinalizer(() =>
          Effect.gen(function* forceStop() {
            process.kill(process.pid, "SIGINT");
            return yield* Effect.never;
          })
        );
        process.kill(process.pid, "SIGTERM");
        return yield* Effect.never;
      }
      if (action === "stop-then-fault" || action === "shutdown") {
        // Fail during the drain, after TERM has started closing the layer.
        yield* Effect.addFinalizer(() =>
          Effect.gen(function* drain() {
            signals.fault("settlement_deadline");
            lifetime?.fault();
            if (action === "shutdown") {
              return yield* Effect.never;
            }
          })
        );
        process.kill(process.pid, "SIGTERM");
        return yield* Effect.never;
      }
      if (action === "SIGTERM" || action === "SIGINT") {
        process.kill(process.pid, action);
        return yield* Effect.never;
      }
      signals.fault("admission_deadline");
      signals.fault("writer_defect");
      if (action === "fault-then-stop") {
        process.kill(process.pid, "SIGTERM");
        return yield* Effect.never;
      }
      if (action === "freshness" || action === "watchdog") {
        lifetime?.fault();
        if (action === "freshness") {
          lifetime?.confirmed(0);
        }
        return yield* Effect.never;
      }
      return yield* Effect.fail("stopped");
    })
  )
);
