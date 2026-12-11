// The process around a worker: run its layer until a signal, or until the connection is gone.
import { Cause, Deferred, Effect, Exit, Layer, Option, Runtime } from "effect";

import type { WorkerStopped } from "./failures.ts";
import { OnWorkerStopped } from "./service.ts";

/** Run `main` until interrupted, or fail with `WorkerStopped` once the SDK has given up the connection. */
export const launch = <E>(
  main: Layer.Layer<never, E>
): Effect.Effect<never, E | WorkerStopped> =>
  Effect.gen(function* launchWorker() {
    const stopped = yield* Deferred.make<never, WorkerStopped>();
    return yield* Layer.launch(main).pipe(
      Effect.provideService(OnWorkerStopped, (error) => {
        Deferred.doneUnsafe(stopped, Effect.fail(error));
      }),
      Effect.raceFirst(Deferred.await(stopped))
    );
  });

const codeSuffix = (error: Error) =>
  "code" in error && typeof error.code === "string" ? ` (${error.code})` : "";

// A signal ends the worker cleanly (0); a failure, a refused or lost connection among them, is 1.
const teardown: Runtime.Teardown = (exit, onExit) => {
  if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
    // An expected failure is one line; a defect gets its stack, on this machine's own console.
    const failure = Cause.findErrorOption(exit.cause);
    console.error(
      Option.isSome(failure) && failure.value instanceof Error
        ? `${failure.value.name}${codeSuffix(failure.value)}: ${failure.value.message}`
        : Cause.pretty(exit.cause)
    );
    onExit(1);
    return;
  }
  onExit(0);
};

const runNode = Runtime.makeRunMain(({ fiber, teardown: finish }) => {
  let signals = 0;
  const onSignal = () => {
    signals += 1;
    // The first signal closes the layer and lets invocations drain; a second one does not wait.
    if (signals > 1) {
      process.exit(130);
    }
    fiber.interruptUnsafe(fiber.id);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  fiber.addObserver((exit) => {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    finish(exit, (code) => process.exit(code));
  });
});

/**
 * Run a worker until SIGINT or SIGTERM, then close its layer: functions unregistered, running
 * invocations given the shutdown grace, wide events flushed, the engine left. Exits 0 after a
 * signal and 1 when the layer fails, including when the engine refuses the worker (another one
 * runs under its name).
 */
export const runMain = <E>(main: Layer.Layer<never, E>): void => {
  runNode(launch(main), { disableErrorReporting: true, teardown });
};
