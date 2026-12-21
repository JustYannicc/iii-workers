import { Effect, Layer } from "effect";
import { WriterLeaseUnavailable } from "iii-effect-adapters/pool-runtime";

import { TeamUnavailable } from "../../gateway/src/team/runtime.ts";
import { runWriter } from "../src/writer-main.ts";

runWriter((observe) =>
  Layer.effectDiscard(
    Effect.gen(function* startup() {
      const signals = yield* observe(undefined);
      const action = process.argv.at(2);
      if (action === "create") {
        return yield* new WriterLeaseUnavailable({
          step: "create_lease_table",
          kind: "denied",
        });
      }
      if (action === "fault-and-lease") {
        signals.fault("lease_lost");
      }
      if (action === "lease" || action === "fault-and-lease") {
        return yield* new WriterLeaseUnavailable({
          step: "acquire",
          kind: "timeout",
        });
      }
      return yield* new TeamUnavailable();
    })
  )
);
