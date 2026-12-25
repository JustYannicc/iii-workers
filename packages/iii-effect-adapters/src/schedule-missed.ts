// A job's records in state, all moved by compare-and-set: the fire claimed across copies (`claim`),
// and for `missed: { run: "once" }` the last fire handled, the fires of the Cron between it and a
// later time being what was missed.
import {
  Cron,
  Duration,
  Effect,
  Predicate,
  Ref,
  Schedule,
  Schema,
} from "effect";
import { call, EvlogLogger, failureName } from "iii-effect";
import type { CallFailed, FunctionSpec, IIIWorker } from "iii-effect";
import { stateGet, stateSwap } from "iii-effect/state";

// Missed fires counted at most, so a long outage of a per-second job stays cheap.
const COUNTED = 10_000;
// Lost compare-and-set races before giving up; each loss means another run moved the record.
const ATTEMPTS = 5;

const STATE_TIMEOUT = "5 seconds";

/** How often a running job looks for a missed fire, and how old a fire must be to count as missed. */
const CHECK_EVERY: Duration.Input = "1 minute";
const GRACE: Duration.Input = "5 seconds";

/** Other runs kept moving the record: this one gave up after `ATTEMPTS` compare-and-sets. */
class RecordContended extends Schema.TaggedError<RecordContended>()(
  "RecordContended",
  { message: Schema.String }
) {}

/** The fires missed: how many (at most 10,000), the first and the latest. */
export interface Missed {
  readonly count: number;
  readonly first: Date;
  readonly latest: Date;
}

/** Where the last fire handled is kept. */
interface Where {
  readonly scope: string;
  readonly key: string;
}

/** The fires of `cron` after `last` and before `at`. */
const firesBetween = (
  cron: Cron.Cron,
  last: Date,
  at: Date
): Missed | undefined => {
  let count = 0;
  let first: Date | undefined;
  let latest: Date | undefined;
  let next = Cron.next(cron, last);
  while (next < at && count < COUNTED) {
    count += 1;
    first ??= next;
    latest = next;
    next = Cron.next(cron, next);
  }
  if (first === undefined || latest === undefined) {
    return undefined;
  }
  // Counting stopped early: the latest is the Cron's own last fire before `at`.
  return { count, first, latest: next < at ? Cron.prev(cron, at) : latest };
};

/** A stored record: the raw value (for compare-and-set) and the time it holds, if it holds one. */
interface Stored {
  readonly raw: unknown;
  readonly last: Date | undefined;
  /** Something is stored, but not a time this module wrote. */
  readonly corrupt: boolean;
}

const recordOf = (raw: unknown): Stored => {
  if (raw === null || raw === undefined) {
    return { corrupt: false, last: undefined, raw: null };
  }
  const last = typeof raw === "string" ? new Date(raw) : undefined;
  return last === undefined || Number.isNaN(last.getTime())
    ? { corrupt: true, last: undefined, raw }
    : { corrupt: false, last, raw };
};

const read = (where: Where) =>
  call(stateGet, where, { timeout: STATE_TIMEOUT }).pipe(Effect.map(recordOf));

// Absent is compared as "set only if there is none". A swap whose answer was lost may have
// landed: the record holds only a time, so finding exactly `to` there counts as this write.
const swap = (where: Where, from: Stored, to: Date) =>
  call(
    stateSwap,
    {
      ...where,
      value: to.toISOString(),
      ...(from.raw === null ? {} : { expected: from.raw }),
    },
    { timeout: STATE_TIMEOUT }
  ).pipe(
    Effect.catchIf(
      (failed) => failed.code === "TIMEOUT",
      () =>
        Effect.map(read(where), (found) => ({
          current: found.raw,
          swapped: found.raw === to.toISOString(),
        }))
    )
  );

/** What a fire found in the record. */
type Recorded =
  /** The record is at or past this fire: a catch-up already ran it. */
  | { readonly handled: true; readonly corrupt: boolean }
  /** The record now holds this fire; `missed` are the fires between the one before and it. */
  | {
      readonly handled: false;
      readonly corrupt: boolean;
      readonly missed: Missed | undefined;
    };

/** Move the record to the fire `at`, and say what was missed since the record before. */
const recordFire = (cron: Cron.Cron, where: Where, at: Date) =>
  Effect.gen(function* recordAndCompare() {
    let record = yield* read(where);
    const { corrupt } = record;
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      if (record.last !== undefined && record.last >= at) {
        return { corrupt, handled: true } satisfies Recorded;
      }
      const result = yield* swap(where, record, at);
      if (result.swapped) {
        const { last } = record;
        const missed =
          last === undefined ? undefined : firesBetween(cron, last, at);
        return { corrupt, handled: false, missed } satisfies Recorded;
      }
      record = recordOf(result.current);
    }
    return yield* new RecordContended({
      message: `the record kept changing (${ATTEMPTS} attempts)`,
    });
  });

/**
 * The fires missed before `before`, claimed by moving the record to the latest of them; `missed` is
 * absent when there is no record yet, nothing was missed, or another run moved the record first.
 * A check never writes a first record: only a real fire does.
 */
const claimMissed = (cron: Cron.Cron, where: Where, before: Date) =>
  Effect.gen(function* claimMissedFires() {
    const record = yield* read(where);
    const missed =
      record.last === undefined
        ? undefined
        : firesBetween(cron, record.last, before);
    if (missed === undefined) {
      return { corrupt: record.corrupt, missed };
    }
    const result = yield* swap(where, record, missed.latest);
    return {
      corrupt: record.corrupt,
      missed: result.swapped ? missed : undefined,
    };
  });

// On the wide event of the run that catches the fires up.
const shown = (log: EvlogLogger["Service"], missed: Missed) => {
  log.set({
    cron: {
      missed: { count: missed.count, first: missed.first.toISOString() },
    },
  });
  return missed;
};

/**
 * The `missed` side of one job, for its handler: what a tick records and what a check claims, with
 * `cron.missed` / `cron.missed_error` on the wide event and one warning for an unreadable record.
 */
export const makeMissed = (
  cron: Cron.Cron,
  where: Where,
  grace: Duration.Input = GRACE
) =>
  Effect.gen(function* missedOfJob() {
    const graceMs = Duration.toMillis(grace);
    const warned = yield* Ref.make(false);
    const settle = <A extends { readonly corrupt: boolean }>(
      attempt: Effect.Effect<A, CallFailed | RecordContended, IIIWorker>
    ) =>
      Effect.gen(function* settleRecord() {
        const log = yield* EvlogLogger;
        const outcome = yield* Effect.result(attempt);
        if (outcome._tag === "Failure") {
          log.set({ cron: { missed_error: failureName(outcome.failure) } });
        } else if (
          outcome.success.corrupt &&
          !(yield* Ref.getAndSet(warned, true))
        ) {
          yield* Effect.logWarning(
            "the record of the last fire is unreadable; counted as none"
          );
        }
        return outcome._tag === "Success" ? outcome.success : undefined;
      });
    return {
      /**
       * A check: the latest missed fire, claimed; or why there is none. A fire counts once it is
       * older than the grace, or older than `observed` (when the observer became active: no tick
       * can come for a fire before it).
       */
      onCheck: (now: Date, observed: number) =>
        Effect.gen(function* checkMissed() {
          const log = yield* EvlogLogger;
          const found = yield* settle(
            claimMissed(
              cron,
              where,
              new Date(Math.max(now.getTime() - graceMs, observed))
            )
          );
          if (found === undefined) {
            return "state unavailable" as const;
          }
          return found.missed === undefined
            ? ("nothing missed" as const)
            : shown(log, found.missed);
        }),
      /** A tick: `"handled"` when a catch-up already ran it, else the fires missed before it. */
      onTick: (at: Date) =>
        Effect.gen(function* tickMissed() {
          const log = yield* EvlogLogger;
          const recorded = yield* settle(recordFire(cron, where, at));
          if (recorded?.handled === true) {
            return "handled" as const;
          }
          return recorded?.missed === undefined
            ? undefined
            : shown(log, recorded.missed);
        }),
    };
  });

/**
 * Call the job's function with `input` now and then every `every`, through the engine so each check
 * is an invocation like any other, until the scope closes. A failed call (engine away) is logged at
 * debug and tried next round; it never fails the scope.
 */
export const checkEvery = <I, O, E>(
  spec: FunctionSpec<I, O, E>,
  input: I,
  every: Duration.Input = CHECK_EVERY
) =>
  Effect.forkScoped(
    call(spec, input, { dispatch: "remote" }).pipe(
      Effect.catchCause((cause) =>
        Effect.logDebug(`${spec.id}: missed-fire check failed`, cause)
      ),
      Effect.repeat(Schedule.spaced(every))
    )
  );

// A claim holds the fire's time and the id of the claim that wrote it: copies claim the same time
// at once, so only the id tells a claim whose answer was lost from another copy's. Earlier
// versions stored the time alone.
const claimOf = (raw: unknown) =>
  Predicate.hasProperty(raw, "at") && typeof raw.at === "string"
    ? {
        by:
          Predicate.hasProperty(raw, "by") && typeof raw.by === "string"
            ? raw.by
            : undefined,
        last: recordOf(raw.at).last,
      }
    : { by: undefined, last: recordOf(raw).last };

/**
 * Claim a fire for this job across every copy; `false` when another copy has it or a later one. A
 * claim whose answer was lost is read back once and counts as won when it holds this claim's id,
 * then or when a retry meets it (the claim landed late).
 */
export const claimFire = (where: Where, at: Date) =>
  Effect.gen(function* claimAcrossCopies() {
    const by = crypto.randomUUID();
    let expected: unknown;
    // A lost race with a stale value retries; a value at or after this fire means another copy won.
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const result = yield* call(
        stateSwap,
        {
          ...where,
          value: { at: at.toISOString(), by },
          ...(expected === undefined ? {} : { expected }),
        },
        { timeout: STATE_TIMEOUT }
      ).pipe(
        Effect.catchIf(
          (failed) => failed.code === "TIMEOUT",
          () =>
            Effect.map(read(where), (found) => ({
              current: found.raw,
              swapped: claimOf(found.raw).by === by,
            }))
        )
      );
      // Our own id: a claim whose answer was lost landed after its read-back, and a retry met it.
      const found = claimOf(result.current);
      if (result.swapped || found.by === by) {
        return true;
      }
      const { last } = found;
      if (last !== undefined && last >= at) {
        return false;
      }
      expected = result.current ?? undefined;
    }
    return false;
  });
