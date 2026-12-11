// A worker for live/across-call.ts to stop mid-call: it serves `<name>::slow` under runMain with
// the given shutdown grace, and prints `started` when a call reaches the handler and what its
// finalizer saw when it ends.
//   node live/across-call-stopping.ts <worker name> <shutdown grace in ms>
import { Cause, Effect, Exit, Layer, Schema } from "effect";

import {
  defineFunction,
  implement,
  layer,
  runMain,
  serve,
} from "../src/index.ts";

const [name = "effx-calls-stopping", grace = "5000"] = process.argv.slice(2);

export const slowOf = (worker: string) =>
  defineFunction({
    description: "Sleeps for the time asked, then answers.",
    id: `${worker}::slow`,
    input: Schema.Struct({ millis: Schema.Int }),
    output: Schema.Struct({ slept: Schema.Int }),
  });

const slow = slowOf(name);

const outcomeOf = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) {
    return "success";
  }
  return Cause.hasInterruptsOnly(exit.cause) ? "interrupted" : "failure";
};

const slowLive = implement(slow, ({ millis }) =>
  Effect.gen(function* slowHandler() {
    yield* Effect.addFinalizer((exit) =>
      Effect.sync(() => {
        console.log(`finalizer ${outcomeOf(exit)}`);
      })
    );
    console.log("started");
    yield* Effect.sleep(millis);
    return { slept: millis };
  })
);

if (process.argv[1]?.endsWith("across-call-stopping.ts") === true) {
  runMain(
    serve(slowLive).pipe(
      Layer.provide(
        layer({
          description: "Stopped mid-call by live/across-call.ts.",
          name,
          shutdownGrace: Number(grace),
          version: "0.0.0-live",
        })
      )
    )
  );
}
