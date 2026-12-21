// A real worker teardown without an engine or a database.
import { Effect, Layer } from "effect";
import { runMain } from "iii-effect";

import { observeWriter } from "../src/observe-writer.ts";

runMain(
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
      signals.fault("settlement_failed");
      signals.fault("writer_defect");
      return yield* Effect.fail("stopped");
    })
  )
);
