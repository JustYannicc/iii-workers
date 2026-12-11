// A process for across-call-scope.test.ts: a worker under runMain calls its own slow function
// and prints, one line each, what its handler's finalizer, the caller and a layer under `serve`
// see when the process gets a signal mid-call. `finish`: the grace outlasts the call. `cut`: no
// grace, the handler never ends by itself.
import { Cause, Deferred, Effect, Exit, Layer, Schema } from "effect";

import {
  call,
  defineFunction,
  implement,
  runMain,
  serve,
  testLayer,
} from "../src/index.ts";

const [mode] = process.argv.slice(2);

const slow = defineFunction({
  description: "Takes its time.",
  id: "test::slow",
  input: Schema.Struct({}),
  output: Schema.Struct({}),
});

const started = Deferred.makeUnsafe<undefined>();
const callerDone = Deferred.makeUnsafe<undefined>();

const outcome = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) {
    return "success";
  }
  return Cause.hasInterruptsOnly(exit.cause) ? "interrupted" : "failure";
};

const slowLive = implement(slow, () =>
  Effect.gen(function* slowHandler() {
    yield* Effect.addFinalizer((exit) =>
      Effect.sync(() => {
        console.log(`handler finalizer: ${outcome(exit)}`);
      })
    );
    yield* Deferred.succeed(started, undefined);
    yield* mode === "finish" ? Effect.sleep("200 millis") : Effect.never;
    return {};
  })
);

// Closed after `serve`: it waits for the caller's answer, so the process prints it before it exits.
const resource = Layer.effectDiscard(
  Effect.addFinalizer(() =>
    Deferred.await(callerDone).pipe(
      Effect.timeout("3 seconds"),
      Effect.ignore,
      Effect.andThen(
        Effect.sync(() => {
          console.log("layer finalizer");
        })
      )
    )
  )
);

const caller = Layer.effectDiscard(
  Effect.gen(function* startCall() {
    yield* Effect.forkDetach(
      call(slow, {}).pipe(
        Effect.result,
        Effect.tap((result) =>
          Effect.sync(() => {
            console.log(
              result._tag === "Success"
                ? "caller: success"
                : `caller: ${result.failure._tag} ${result.failure.code}`
            );
          })
        ),
        Effect.ensuring(Deferred.succeed(callerDone, undefined))
      )
    );
    yield* Deferred.await(started);
    console.log("ready");
  })
);

runMain(
  caller.pipe(
    Layer.provide(
      serve(slowLive).pipe(
        Layer.provideMerge(resource),
        Layer.provideMerge(
          testLayer({ shutdownGrace: mode === "finish" ? "5 seconds" : 0 })
        )
      )
    )
  )
);
