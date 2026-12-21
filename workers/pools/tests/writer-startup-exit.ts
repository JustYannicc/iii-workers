import { Effect, Layer } from "effect";
import { WriterLeaseUnavailable } from "iii-effect-adapters/pool-runtime";

import { TeamUnavailable } from "../../gateway/src/team/runtime.ts";
import { runWriter } from "../src/writer-main.ts";

runWriter((observe) =>
  Layer.effectDiscard(
    Effect.gen(function* startup() {
      yield* observe(undefined);
      if (process.argv.at(2) === "lease") {
        return yield* new WriterLeaseUnavailable({
          step: "acquire",
          kind: "timeout",
        });
      }
      return yield* new TeamUnavailable();
    })
  )
);
