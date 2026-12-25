import type { ServerResponse } from "node:http";

import { Deferred, Effect, Exit } from "effect";

import { denied } from "./vault-records.ts";

interface Replacement {
  readonly value: string;
  readonly disconnected: AbortSignal;
}

interface Waiting {
  readonly claim: string;
  readonly next: Deferred.Deferred<Replacement>;
  readonly finished: Deferred.Deferred<boolean>;
}

// One map per vault listener. Only the original runtime.run can execute the
// commit. A second HTTP request supplies its input and waits for the result.
export const refreshContinuations = (fresh?: () => boolean) => {
  const waiting = new Map<string, Waiting>();

  // Capture the slot's generation before attempting the claim. A clear
  // can cancel it after the vault swap but before the waiter registers.
  const generations = new Map<string, symbol>();
  const prepare = (account: string) => {
    const generation = generations.get(account);
    return <E, R>(
      claim: string,
      response: ServerResponse,
      commit: (replacement: Replacement) => Effect.Effect<string, E, R>,
      /** The proxy never came back with a sign-in, and none is taken now. */
      lost: Effect.Effect<void> = Effect.void
    ) =>
      Effect.acquireUseRelease(
        Effect.suspend(() => {
          if (generations.get(account) !== generation) {
            return Effect.fail(denied());
          }
          const entry: Waiting = {
            claim,
            next: Deferred.makeUnsafe(),
            finished: Deferred.makeUnsafe(),
          };
          waiting.set(account, entry);
          return Effect.succeed(entry);
        }),
        (entry) =>
          Effect.gen(function* finishRefresh() {
            if (fresh?.() === false) {
              return yield* Effect.fail(denied());
            }
            response.end("swapped");
            // Even a delayed claim reply must arrive inside the proxy's 150 s
            // deadline. It then has 12 s for usage and 45 s to finish. The
            // runtime's drain cut and lease loss interrupt this wait earlier.
            const replacement = yield* Deferred.await(entry.next).pipe(
              Effect.timeoutOrElse({
                duration: 210_000,
                orElse: () => lost.pipe(Effect.andThen(Effect.fail(denied()))),
              })
            );
            return yield* commit(replacement);
          }),
        (entry, exit) =>
          Effect.suspend(() => {
            if (waiting.get(account) === entry) {
              waiting.delete(account);
            }
            return Deferred.succeed(entry.finished, Exit.isSuccess(exit));
          })
      );
  };

  const submit = (
    account: string,
    expected: string,
    replacement: Replacement
  ) =>
    Effect.gen(function* submitCommit() {
      const entry = waiting.get(account);
      if (
        !entry ||
        entry.claim !== expected ||
        !(yield* Deferred.succeed(entry.next, replacement))
      ) {
        return yield* Effect.fail(denied());
      }
      if (!(yield* Deferred.await(entry.finished))) {
        return yield* Effect.fail(denied());
      }
      return "swapped";
    });

  // The durable disconnect hold rejects every subsequent commit. Release
  // the waiting runtime task even if the proxy never comes back.
  const cancel = (account: string) => {
    generations.set(account, Symbol("disconnect"));
    const entry = waiting.get(account);
    if (entry) {
      Deferred.doneUnsafe(entry.next, Effect.interrupt);
    }
  };
  return { prepare, submit, cancel };
};
