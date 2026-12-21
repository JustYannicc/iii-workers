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
      if (action === "watchdog") {
        const lifetime = yield* WriterLifetime;
        lifetime?.fault();
        return yield* Effect.never;
      }
      return yield* Effect.fail("stopped");
    })
  )
);
