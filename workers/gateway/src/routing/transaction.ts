import { Cause, Context, Effect, Exit, Fiber, Option } from "effect";
import { SqlClient, SqlError } from "effect/sql";
import { leaseTransaction } from "iii-effect-adapters/generation";
import type { Ending } from "iii-effect-adapters/generation";
import { ask, nothing, unread } from "iii-effect-adapters/questions";
import type { Questions } from "iii-effect-adapters/questions";

import { outage, rejected } from "./outage.ts";
import type { Patience } from "./outage.ts";
import type { RouterOptions } from "./types.ts";

type Register = (release: () => void) => void;
type Owner = Pick<RouterOptions, "pool" | "generation">;

interface Attempt extends Owner {
  readonly connection: SqlClient.TransactionConnection.Service[0];
  readonly register: Register;
}

const current = Context.Reference<Attempt | null>("gateway/RouteAttempt", {
  defaultValue: () => null,
});

// Only a hook on this transaction's connection and generation participates.
// A standalone write has no routing retry. A denial that had begun when an outage
// cut it off keeps that reservation, which leaves its quarter uncertified.
export const onRouteRetry = (owner: Owner) =>
  Effect.gen(function* registerRetry() {
    const attempt = yield* current;
    if (
      attempt?.pool !== owner.pool ||
      attempt.generation !== owner.generation
    ) {
      return;
    }
    const sql = yield* SqlClient.SqlClient;
    const active = yield* Effect.serviceOption(sql.transactionService);
    return Option.isSome(active) && active.value[0] === attempt.connection
      ? attempt.register
      : undefined;
  });

const serialized = (cause: Cause.Cause<unknown>) => {
  const [only] = cause.reasons;
  return (
    cause.reasons.length === 1 &&
    only !== undefined &&
    Cause.isFailReason(only) &&
    SqlError.isSqlError(only.error) &&
    only.error.reason._tag === "SerializationError"
  );
};

export interface CommitObserver<A> {
  readonly pending: (value: A | undefined) => void;
  readonly committed: (value: A) => void;
}

type Fence = Pick<RouterOptions, "pool" | "generation" | "check" | "lease">;
type Work<A> = Effect.Effect<A, unknown, SqlClient.SqlClient>;

export const transaction = <A>(
  fence: Fence,
  work: Work<A>,
  observer?: CommitObserver<A>,
  patience?: Patience<A>
) =>
  transactionWith(
    fence,
    nothing,
    () => work.pipe(Effect.map((value) => ({ value }))),
    observer,
    patience
  );

/** The same, with questions that go out with the first lease check. They may
 * lock but never write. */
export const transactionWith = <Q, A>(
  { pool, generation, check, lease }: Fence,
  questions: Questions<Q, unknown, SqlClient.SqlClient>,
  work: (answer: Work<Q>) => Work<Ending<A, unknown>>,
  observer?: CommitObserver<A>,
  patience?: Patience<A>
) =>
  Effect.gen(function* run() {
    const sql = yield* SqlClient.SqlClient;
    // Local to this execution, even when the same Effect is run again.
    const releases: (() => void)[] = [];
    let committing = false;
    const attempts = outage(patience);
    // Runs once the first check was answered.
    const begin = (answer: Work<Q>) =>
      Effect.gen(function* afterCheck() {
        // Only a fresh attempt gets here again. If the last one was saved after
        // all, the seal misses its delivery and leaves a gap, never a wrong sum.
        // Never release on the last failure or before rechecking the lease.
        for (const release of releases.splice(0)) {
          release();
        }
        const active = yield* Effect.serviceOption(sql.transactionService);
        const attempt =
          Option.isSome(active) && active.value[1] === 0
            ? {
                pool,
                generation,
                connection: active.value[0],
                register: (release: () => void) => {
                  releases.push(release);
                },
              }
            : null;
        return yield* Effect.provideService(work(answer), current, attempt);
      });
    const pending = (value: A) => {
      if (observer) {
        // Last action before handing the successful body to COMMIT.
        committing = true;
        observer.pending(value);
      }
    };
    const committed = (value: A) => {
      observer?.committed(value);
    };
    const write = lease
      ? leaseTransaction(lease, questions, begin, {
          // Selection, hooks and the state's write follow one another.
          sequential: true,
          starting: attempts.starting,
          begun: attempts.begun,
          failed: attempts.failed,
          committed,
          pending: (value) => {
            pending(value);
            attempts.pending(value);
          },
        })
      : attempts.transaction(
          Effect.gen(function* checkAlone() {
            yield* check;
            const { last = [], value } = yield* begin(
              yield* ask(unread(questions))
            );
            const answers = yield* sql.batch(
              last.map(({ statement }) => statement(sql))
            );
            for (const [index, { refusal }] of last.entries()) {
              const because = refusal(answers[index]);
              if (because !== undefined) {
                return yield* Effect.fail(because);
              }
            }
            yield* check;
            yield* sql.afterCommit(
              Effect.sync(() => {
                committed(value);
              })
            );
            pending(value);
            return value;
          })
        );
    // Cancellation must still stop acquisition and the body. Once COMMIT
    // starts, let this attempt finish cleanup and read its own exit before
    // delivering cancellation. Otherwise interruption can hide a rejection.
    const observed = observer
      ? Effect.acquireUseRelease(
          Effect.forkChild(write),
          Fiber.join,
          (fiber) => {
            if (!committing) {
              return Fiber.interrupt(fiber);
            }
            return Effect.map(Fiber.await(fiber), (exit) => {
              committing = false;
              if (Exit.isFailure(exit) && rejected(exit.cause)) {
                observer.pending(undefined);
              }
            });
          }
        )
      : write;
    return yield* observed.pipe(
      Effect.sandbox,
      Effect.retry({ times: 3, while: serialized }),
      attempts.repeat
    );
  });
