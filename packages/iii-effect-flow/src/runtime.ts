// One record's life, in four files: this one holds what they share (the runtime, leases, the
// record's data, moving it on, ending it); work.ts is one try of a work stage, ask.ts the question
// and its reminder, attend.ts what a record needs whenever anything looks at it. Every step
// re-reads the record and changes it by compare-and-set against the stage and visit it saw, so a
// step that comes late (a second copy, a crash's leftovers, an old answer) changes nothing.
import { Cause, Clock, Duration, Effect, Fiber, Option, Schema } from "effect";
import type { Semaphore } from "effect";
import { ranUnwritten } from "iii-effect";
import type { FunctionSpec, IIIWorker } from "iii-effect";
import { CallFailed } from "iii-effect/contract";

import { mayMove } from "./declare.ts";
import type {
  Asked,
  Called,
  Context,
  Next,
  Stage,
  WorkStage,
} from "./declare.ts";
import { MigrationFailedError } from "./migration.ts";
import { MoveRefusedError } from "./refused.ts";
import type { Lease, Store, Stored } from "./store.ts";

export const TryInput = Schema.Struct({
  key: Schema.String,
  visit: Schema.Int,
});
export const Outcome = Schema.Struct({ outcome: Schema.String });
export type StageSpec = FunctionSpec<
  typeof TryInput.Type,
  typeof Outcome.Type,
  CallFailed
>;

const HISTORY = 50;
export const millis = (input: Duration.Input) =>
  Duration.toMillis(Duration.fromInputUnsafe(input));
export const messageOf = (cause: Cause.Cause<unknown>) =>
  Cause.pretty(cause).split("\n")[0] ?? "failed";

/** What the record functions share: the declaration, the store, and this process. */
export interface Runtime<D, R> {
  readonly id: string;
  readonly version: number;
  readonly stages: Readonly<Record<string, Stage<D, string, R>>>;
  readonly store: Store;
  /** This process, as a lease names it. */
  readonly owner: string;
  /** How long a lease lasts without being renewed: how long work a crash cut off keeps others away. */
  readonly leaseMillis: number;
  /** The tokens of the tries, reminders and closes running in this process now: each names its lease. */
  readonly running: Set<string>;
  readonly decode: (json: unknown) => Effect.Effect<D, unknown>;
  /** Check a value of the data's own type (not its JSON form), such as data with a patch applied. */
  readonly validate: (value: unknown) => Effect.Effect<D, unknown>;
  readonly encode: (data: D) => Effect.Effect<Schema.Json, unknown>;
  readonly migrate: ((old: unknown, fromVersion: number) => D) | undefined;
  readonly stageSpecs: Readonly<Record<string, StageSpec>>;
  readonly answerId: string;
  /** Hands a question to whatever reaches the person: the flow's `askWith`. */
  readonly askWith: (
    question: Asked
  ) => Effect.Effect<void, unknown, R | IIIWorker>;
  /** Start `effect` in the background, inside the flow's layer: it stops when the layer does. */
  readonly fork: (effect: Effect.Effect<void, never, R | IIIWorker>) => void;
  /** Look at `key` again at `at` (epoch ms). */
  readonly arm: (key: string, at: number) => Effect.Effect<void>;
  /** Call `<id>::<stage>` for one try. */
  readonly dispatch: (record: Stored) => Effect.Effect<void>;
  /** The places of a work stage: a try holds one while it runs in this process. */
  readonly places: (stage: string) => Semaphore.Semaphore | undefined;
  /** Do what the record needs now: attend.ts, passed in so the files do not import each other in a ring. */
  readonly attend: (
    record: Stored
  ) => Effect.Effect<void, unknown, R | IIIWorker>;
  /** A record that ended or failed belongs to a set: count it. */
  readonly memberEnded: (
    set: string,
    key: string
  ) => Effect.Effect<void, unknown, R | IIIWorker>;
}

/** A token of its own for one try, reminder or close: its lease names it, and only it clears it. */
export const newToken = <D, R>(rt: Runtime<D, R>) =>
  `${rt.owner}#${crypto.randomUUID()}`;

/**
 * Whether a lease still holds. One of this process holds while the call that took it still runs
 * here; one this process left behind (its call ended badly) is free. Another process's holds
 * until it expires.
 */
export const holds = <D, R>(
  rt: Runtime<D, R>,
  lease: Lease | undefined,
  now: number
) => {
  if (lease === undefined) {
    return false;
  }
  return lease.owner.startsWith(`${rt.owner}#`)
    ? rt.running.has(lease.owner)
    : lease.until > now;
};

/** A call to a function no worker serves (its worker is restarting, or not there yet) never ran. */
export const unserved = (
  cause: Cause.Cause<unknown>,
  calls: readonly Called[] | undefined
) =>
  cause.reasons.some((reason) => {
    if (reason._tag !== "Fail" || !(reason.error instanceof CallFailed)) {
      return false;
    }
    const { code, functionId } = reason.error;
    // Only a function the stage declares it calls: one missing deeper down was reached by a call that ran.
    return (
      code === "function_not_found" &&
      (calls ?? []).some((spec) => spec.id === functionId)
    );
  });

/**
 * A call whose function ran, though its answer could not be written. Made again it would run a second
 * time, so it is not, unless the stage declares the function and its contract says it only reads.
 */
export const ranAlready = (
  cause: Cause.Cause<unknown>,
  calls: readonly Called[] | undefined
) =>
  cause.reasons.some((reason) => {
    if (reason._tag !== "Fail" || !(reason.error instanceof CallFailed)) {
      return false;
    }
    const { functionId } = reason.error;
    return (
      ranUnwritten(reason.error) &&
      !(calls ?? []).some(
        ({ id, readOnly }) => id === functionId && readOnly === true
      )
    );
  });

/** Work stopped because its lease could not be renewed: another process may take it over now. */
export class LeaseLostError extends Error {
  override readonly name = "LeaseLostError";
  /** The work never started: its lease was written too late to leave enough of it. */
  readonly notStarted: boolean;
  constructor(message: string, notStarted = false) {
    super(message);
    this.notStarted = notStarted;
  }
}

/** Whether a failure is work that never started, which did nothing and so is not a try. */
export const neverStarted = (cause: Cause.Cause<unknown>) =>
  cause.reasons.some(
    (reason) =>
      reason._tag === "Fail" &&
      reason.error instanceof LeaseLostError &&
      reason.error.notStarted
  );

/**
 * Run `work` while renewing its lease every third of `leaseMillis`. A lease held by work that still
 * runs never expires, and one whose process died expires within `leaseMillis`. The work is stopped,
 * with a warning, once a renewal answers that the lease is no longer its own, and in any case a
 * third of `leaseMillis` before the lease runs out unrenewed (the state worker or the engine away):
 * another process may take the work over then, and two must not run it. That stop is a time, read
 * off the clock before every step, not a count of renewals: a slow start, a slow renewal or a timer
 * that fires late cannot carry the work past it: the watch wakes at most halfway to it, and a renewal
 * still unanswered at it counts as failed. The work's fiber has ended when this fails, its finalizers
 * and any uninterruptible part run to their end, however long that takes; what they reach outside
 * this process is kept from happening twice only by an idempotency key or a fencing token.
 */
/** What a held run needs of its flow: its id, for messages, and how long a lease lasts. */
export interface Holder {
  readonly id: string;
  readonly leaseMillis: number;
}

export const whileHeld = <A, E, R2>(
  rt: Holder,
  heldUntil: number,
  renew: (until: number) => Effect.Effect<boolean, unknown>,
  work: Effect.Effect<A, E, R2>
): Effect.Effect<A, E | LeaseLostError, R2> => {
  const period = Math.max(1, rt.leaseMillis / 3);
  const held = { until: heldUntil };
  const stopAt = () => held.until - period;
  const lost = (why: string) =>
    Effect.fail(new LeaseLostError(`${rt.id}: ${why}`));
  const watch: Effect.Effect<never, LeaseLostError> = Effect.gen(
    function* holdLease() {
      for (;;) {
        const asleep = yield* Clock.currentTimeMillis;
        // At most halfway to the stop: a renewal always has time left to be answered, even when
        // a slow start left less than a period of the lease.
        yield* Effect.sleep(
          Duration.millis(
            Math.max(0, Math.min(period, (stopAt() - asleep) / 2))
          )
        );
        const now = yield* Clock.currentTimeMillis;
        if (now < stopAt()) {
          const until = now + rt.leaseMillis;
          // A renewal still unanswered when the work must stop counts as failed.
          const answered = yield* renew(until).pipe(
            Effect.timeoutOption(Duration.millis(stopAt() - now)),
            Effect.orElseSucceed(() => Option.none<boolean>())
          );
          if (answered._tag === "None") {
            yield* Effect.logWarning(
              `${rt.id}: a lease could not be renewed; the work stops at ${new Date(stopAt()).toISOString()}`
            );
          } else if (answered.value) {
            held.until = until;
          } else {
            return yield* lost("stopped: its lease is no longer its own");
          }
        }
        // Read again, with no timer in between: the renewal itself took time.
        if ((yield* Clock.currentTimeMillis) >= stopAt()) {
          return yield* lost("stopped before its lease ran out unrenewed");
        }
      }
    }
  );
  // Masked from the fork until the stop is in place, so an interruption in between cannot leave the
  // work running past this; `forkChild` still forks it interruptible (its default).
  return Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* holding() {
      if ((yield* Clock.currentTimeMillis) >= stopAt()) {
        return yield* Effect.fail(
          new LeaseLostError(
            `${rt.id}: not started: too little of its lease was left`,
            true
          )
        );
      }
      const running = yield* Effect.forkChild(work);
      // Stopped work is waited for: its lease is not given up while its code still runs.
      return yield* restore(
        Fiber.join(running).pipe(Effect.raceFirst(watch))
      ).pipe(Effect.onError(() => Fiber.interrupt(running)));
    })
  );
};

export const same = (record: Stored) => (other: Stored) =>
  other.stage === record.stage && other.visit === record.visit;

export const contextOf = <D, R>(
  rt: Runtime<D, R>,
  record: Stored,
  suffix = ""
): Context => ({
  attempt: record.attempts,
  idempotencyKey: `${rt.id}/${record.key}/${record.stage}/${record.visit}${suffix}`,
  key: record.key,
  visit: record.visit,
});

/** The record's data in today's shape. One that cannot be read is marked `broken` and left; the mark goes when it can. */
export const dataOf = <D, R>(rt: Runtime<D, R>, record: Stored) => {
  const { migrate } = rt;
  const read =
    record.v < rt.version && migrate !== undefined
      ? Effect.try({
          catch: (error) =>
            new MigrationFailedError(
              error instanceof Error ? error.message : String(error),
              { cause: error }
            ),
          try: () => migrate(record.data, record.v),
        })
      : rt.decode(record.data);
  return read.pipe(
    Effect.tapCause((cause) =>
      rt.store
        .update(record.key, same(record), (stored) => ({
          ...stored,
          broken: messageOf(cause),
        }))
        .pipe(Effect.ignore)
    ),
    Effect.tap(() =>
      record.broken === undefined
        ? Effect.void
        : rt.store
            .update(record.key, same(record), (stored) => {
              const { broken: _mended, ...rest } = stored;
              return rest;
            })
            .pipe(Effect.ignore)
    )
  );
};

/**
 * Move a record on: the new stage, the next visit, the data patched, every flag of the old stage
 * dropped. With `lease`, only while the record is still held by that lease: a try that lost its
 * lease to another process cannot move the record its successor is working on.
 */
/**
 * Whether a writer may write a record: as the holder of its lease (`lease`), or, holding none, while
 * the record as stored still passes the writer's own check (`still`). Without either, stage and
 * visit alone decide.
 */
const mayWrite = (
  stored: Stored,
  lease: string | undefined,
  still: ((stored: Stored) => boolean) | undefined
): boolean => {
  if (lease !== undefined) {
    return stored.lease?.owner === lease;
  }
  return still === undefined || still(stored);
};

export const move = <D, R>(
  rt: Runtime<D, R>,
  record: Stored,
  next: Next,
  lease?: string,
  still?: (stored: Stored) => boolean
) =>
  Effect.gen(function* moveRecord() {
    const from = rt.stages[record.stage];
    if (!mayMove(from, next.to)) {
      return yield* Effect.fail(
        new MoveRefusedError(
          `${rt.id}: ${record.stage} may not move to ${next.to}`
        )
      );
    }
    const data = yield* dataOf(rt, record);
    // A patch is checked against the data's schema; a field the schema does not have is refused,
    // rather than dropped without a word.
    const patched =
      next.patch === undefined
        ? data
        : yield* rt
            .validate({ ...data, ...next.patch })
            .pipe(
              Effect.mapError(
                () =>
                  new MoveRefusedError(
                    `${rt.id}: the patch does not fit the data (${Object.keys(next.patch ?? {}).join(", ")})`
                  )
              )
            );
    const unknown = Object.keys(next.patch ?? {}).filter(
      (field) =>
        !(
          typeof patched === "object" &&
          patched !== null &&
          Object.hasOwn(patched, field)
        ) && next.patch?.[field] !== undefined
    );
    if (unknown.length > 0) {
      return yield* Effect.fail(
        new MoveRefusedError(
          `${rt.id}: the data has no field ${unknown.join(", ")}`
        )
      );
    }
    const encoded = yield* rt.encode(patched);
    const now = yield* Clock.currentTimeMillis;
    const moved: Stored = {
      attempts: 0,
      data: encoded,
      enteredAt: now,
      history: [...record.history, { at: now, stage: next.to }].slice(-HISTORY),
      key: record.key,
      stage: next.to,
      v: rt.version,
      visit: record.visit + 1,
      ...(record.set === undefined ? {} : { set: record.set }),
    };
    const written = yield* rt.store.update(
      record.key,
      (other) => same(record)(other) && mayWrite(other, lease, still),
      () => moved
    );
    if (Option.isSome(written)) {
      yield* rt.attend(written.value);
    }
    return Option.isSome(written);
  });

/** The record ended: stamp it, move it to the ended scope, and count it in its set. */
export const finish = <D, R>(rt: Runtime<D, R>, record: Stored) =>
  Effect.gen(function* finishRecord() {
    const now = yield* Clock.currentTimeMillis;
    const stamped =
      record.endedAt === undefined ? { ...record, endedAt: now } : record;
    if (
      record.endedAt === undefined &&
      Option.isNone(
        yield* rt.store.update(record.key, same(record), () => stamped)
      )
    ) {
      return;
    }
    yield* rt.store.retire(stamped);
    if (stamped.set !== undefined) {
      yield* rt.memberEnded(stamped.set, stamped.key);
    }
  });

/** Gave up: to `onFail`, or marked failed where it is (which a set counts as ended). */
export const giveUp = <D, R>(
  rt: Runtime<D, R>,
  record: Stored,
  stage: WorkStage<D, string, R>,
  reason: string,
  lease?: string,
  still?: (stored: Stored) => boolean
) =>
  Effect.gen(function* giveUpRecord() {
    if (stage.onFail !== undefined) {
      yield* move(rt, record, { to: stage.onFail }, lease, still);
      return;
    }
    const marked = yield* rt.store.update(
      record.key,
      (other) => same(record)(other) && mayWrite(other, lease, still),
      (stored) => {
        // The lease's holder writes the record as it knows it; a writer holding none, as stored.
        const {
          lease: _lease,
          retryAt: _retry,
          ...rest
        } = lease === undefined ? stored : record;
        return { ...rest, failed: reason };
      }
    );
    if (Option.isSome(marked) && record.set !== undefined) {
      yield* rt.memberEnded(record.set, record.key);
    }
  });
