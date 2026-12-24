// The one machine: whose turn it is, one job at a time, and what is made of how it ended. It has no
// part in listening, so GitHub being away for a while ends no job.
import { randomBytes } from "node:crypto";

import {
  Cause,
  Clock,
  Effect,
  Option,
  Result,
  Stream,
  SubscriptionRef,
} from "effect";
import { sayingChanges } from "iii-effect";

import type { Queue } from "./actions.ts";
import { AGAIN_MS, Board, change, turnOf } from "./board.ts";
import { nameOf } from "./listener.ts";
import { NoRegistration, Registrations } from "./registration.ts";
import { settings } from "./settings.ts";
import { Machines } from "./vm.ts";
import type { Ended } from "./vm.ts";

/** How long GitHub may take to say that a job is over once its machine is gone. */
const WORD_WITHIN_MS = 120_000;
const MOST_PAUSE_MS = 600_000;

/** Waits until the machine is somebody's, and says whose. */
const nextTurn = Effect.gen(function* nextTurn() {
  const { state } = yield* Board;
  const turn = Effect.gen(function* turn() {
    const { take_jobs } = yield* settings.get;
    const now = yield* Clock.currentTimeMillis;
    return take_jobs ? turnOf(yield* SubscriptionRef.get(state), now) : null;
  });
  return yield* Stream.merge(
    Stream.merge(SubscriptionRef.changes(state), settings.changes),
    // For what only time changes: a pause that ends.
    Stream.tick("1 second")
  ).pipe(
    Stream.mapEffect(() => turn),
    Stream.filter((name) => name !== null),
    Stream.runHead
  );
});

/**
 * Fails unless the repository is private. Asked without a login, a private one is not there (404).
 * Any other answer, GitHub's limit for such questions among them, says nothing: connect then asks
 * with the login, as it does before every new registration.
 */
const stillPrivate = Effect.fnUntraced(function* stillPrivate(
  repository: string,
  queue: Queue
) {
  const seen = yield* queue.seenByAnybody;
  if (seen === "yes") {
    return yield* new NoRegistration({ reason: "not-private" });
  }
  if (seen === "unknown") {
    const registrations = yield* Registrations;
    yield* registrations.forget(repository);
    yield* registrations.ask(repository);
  }
});

const job = Effect.fnUntraced(function* job(repository: string, queue: Queue) {
  const machines = yield* Machines;
  yield* stillPrivate(repository, queue);
  const name = `iii-${randomBytes(6).toString("hex")}`;
  const { jit, runner } = yield* queue.oneJob(name);
  const ended = yield* machines.run(repository, jit);
  // Whatever happened, nothing stays registered that no machine will use.
  yield* queue
    .remove(runner)
    .pipe(sayingChanges("removing a used runner"), Effect.ignore);
  return { ended, name };
});

/** What the board says once the machine is free again. */
const after = Effect.fnUntraced(function* after(
  repository: string,
  how: Result.Result<
    { readonly ended: Ended; readonly name: string },
    { readonly message: string }
  >
) {
  const now = yield* Clock.currentTimeMillis;
  const free = { freeAt: now, holder: null };
  if (Result.isSuccess(how) && how.success.ended.how === "ran") {
    const { name } = how.success;
    yield* change(
      repository,
      () => ({
        awaiting: { name, until: now + WORD_WITHIN_MS },
        held: null,
        pause: AGAIN_MS,
        servedAt: now,
      }),
      free
    );
    return;
  }
  if (Result.isSuccess(how) && how.success.ended.how === "later") {
    const held = how.success.ended.why;
    yield* change(repository, () => ({ held }), {
      ...free,
      machineFrom: now + AGAIN_MS,
    });
    yield* Effect.logWarning(`no machine for ${repository} yet: ${held}`);
    return;
  }
  const held = Result.isFailure(how)
    ? how.failure.message
    : "The virtual machine failed. Whoever runs this machine finds why in its log.";
  yield* change(
    repository,
    ({ pause }) => ({
      held,
      notBefore: now + pause,
      pause: Math.min(pause * 2, MOST_PAUSE_MS),
      servedAt: now,
    }),
    free
  );
  yield* Effect.logWarning(`no job ran for ${repository}: ${held}`);
});

const oneTurn = Effect.gen(function* oneTurn() {
  const turn = yield* nextTurn;
  if (Option.isNone(turn)) {
    return;
  }
  const { state } = yield* Board;
  const repository = turn.value;
  const { repositories } = yield* SubscriptionRef.get(state);
  const queue = repositories.get(repository)?.queue ?? null;
  if (queue === null) {
    return;
  }
  yield* change(repository, () => ({}), { holder: repository });
  yield* after(repository, yield* Effect.result(job(repository, queue)));
});

/** Runs the waiting jobs one after the other, for as long as the worker runs. */
export const machineLoop = Effect.forever(
  oneTurn.pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.gen(function* broke() {
            const { state } = yield* Board;
            yield* Effect.logError(
              `a job's turn broke in the worker itself (${nameOf(cause)})`
            );
            yield* Effect.sleep(AGAIN_MS);
            yield* SubscriptionRef.update(state, (now) => ({
              ...now,
              holder: null,
            }));
          })
    )
  )
);
