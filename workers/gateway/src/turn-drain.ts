import { Effect, FiberSet, Option } from "effect";

// Scope finalizers run in reverse order. After the sockets close, allow up to
// one second for HTTP handoffs and cap writes, then one for the records.
export const turnDrain = (stage: string) =>
  Effect.gen(function* drain() {
    const pending = yield* FiberSet.make();
    yield* Effect.addFinalizer(() =>
      FiberSet.awaitEmpty(pending).pipe(
        Effect.interruptible,
        Effect.timeoutOption("1 second"),
        Effect.flatMap((result) =>
          Option.isNone(result)
            ? Effect.logWarning(
                `Gateway shutdown timed out waiting for ${stage}`
              )
            : Effect.void
        )
      )
    );
    return pending;
  });
