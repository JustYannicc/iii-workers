import { Deferred, Effect } from "effect";
import type { Clock } from "effect";
import { SqlClient, SqlError } from "effect/sql";

import { check, LeaseLost, renew, withConfirmation } from "./generation.ts";
import type { Generation } from "./generation.ts";
import { lookAtLease } from "./lease-look.ts";
import type { DatabaseReadOnly } from "./lease-look.ts";
import { databaseAway } from "./pool-database-away.ts";

type Failure = DatabaseReadOnly | LeaseLost | SqlError.SqlError;
const nanos = 1_000_000n;
const retryMs = 250;
// Only the name of the fault depends on this. The deadline below ends a writer
// that cannot renew, whatever the database answers.
const transient = (error: Failure) =>
  SqlError.isSqlError(error) &&
  (error.isRetryable || databaseAway(error) !== undefined);

export type LeaseFault =
  | "freshness_expired"
  | "lease_lost"
  | "release_unconfirmed"
  | "renewal_unconfirmed"
  | "writer_defect";

interface Options {
  readonly acquired: Generation;
  readonly started: bigint;
  readonly clock: Clock.Clock;
  readonly ttlMs: number;
  readonly renewMs: number;
  readonly pauseMs: number;
  readonly fault: (reason: LeaseFault) => Effect.Effect<void>;
  readonly onPause?: (() => void) | undefined;
  readonly stopped: () => boolean;
  readonly end: Effect.Effect<void>;
  readonly report: (remainingMs: number) => void;
  readonly heartbeat?: SqlClient.SqlClient | undefined;
}

// A missed deadline blocks new work even while the driver is still cancelling.
// Only this loop can advance the proof. Never retry a business transaction here.
export const confirmation = (options: Options) => {
  const { acquired, ttlMs, renewMs, pauseMs, clock, fault, end } = options;
  let retiring = false;
  const stopped = () => retiring || options.stopped();
  const now = () => clock.monotonicTimeNanosUnsafe();
  const lifetime = BigInt(ttlMs - renewMs) * nanos;
  const interval = BigInt(renewMs) * nanos;
  let confirmed = options.started;
  let epoch = 0;
  let suspended = false;
  let pauses = 0;
  let wake = Deferred.makeUnsafe<undefined>();
  let change = Deferred.makeUnsafe<undefined>();
  const shared = pauseMs
    ? new BigInt64Array(new SharedArrayBuffer(8))
    : undefined;
  const remaining = () => Number(confirmed + lifetime - now()) / 1_000_000;
  const due = () => confirmed + 2n * interval;
  const publish = () => {
    if (shared) {
      const start = process.hrtime.bigint();
      Atomics.store(
        shared,
        0,
        suspended || stopped() ? 0n : start + due() - now()
      );
    }
  };
  const notify = () => {
    const previous = change;
    change = Deferred.makeUnsafe<undefined>();
    Deferred.doneUnsafe(previous, Effect.undefined);
  };
  const suspend = () => {
    if (!suspended) {
      suspended = true;
      publish();
      options.onPause?.();
      Deferred.doneUnsafe(wake, Effect.undefined);
      notify();
    }
  };
  const fresh = () =>
    !stopped() &&
    remaining() > 0 &&
    (!pauseMs || (!suspended && now() < due()));
  const expired = fault("freshness_expired");
  // A renewal or check queued behind our release sees the expired row.
  // Only the matching UPDATE under the row lock can retire this proof.
  const lost = Effect.suspend(() =>
    retiring ? Effect.void : fault("lease_lost")
  );
  // An unavailable identity read can precede the first missed heartbeat.
  // Waiting for a new proof must not suspend unrelated traffic.
  const waitForProof = (next: boolean) =>
    Effect.gen(function* waitForRenewal() {
      const version = epoch;
      const confirmedNow = () => fresh() && (!next || version !== epoch);
      while (!confirmedNow()) {
        const left = remaining();
        if (left <= 0 && !stopped()) {
          yield* expired;
        }
        if (!pauseMs || stopped() || left <= 0) {
          return false;
        }
        if (!fresh()) {
          suspend();
        }
        yield* Effect.raceFirst(Deferred.await(change), end).pipe(
          Effect.timeoutOrElse({
            duration: Math.ceil(left),
            orElse: () => Effect.void,
          })
        );
      }
      return true;
    });
  const wait = waitForProof(false);
  const token = pauseMs
    ? withConfirmation(acquired, {
        fresh,
        wait,
        fault: lost,
        completedPauses: () => pauses,
        // Without suspending anything: the proof so far still counts. During a renewal
        // the wish is dropped, and the next one comes after `renewMs`.
        renewSoon: () => {
          Deferred.doneUnsafe(wake, Effect.undefined);
        },
      })
    : acquired;
  const missed = (version: number) =>
    Effect.suspend(() => {
      if (remaining() <= 0) {
        return expired;
      }
      if (version === epoch) {
        suspend();
      }
      return Effect.void;
    });
  const attempt = <R>(work: Effect.Effect<void, Failure, R>) =>
    Effect.suspend(() => {
      const version = epoch;
      const failed = (cause: Failure) => {
        if (cause instanceof LeaseLost) {
          return lost;
        }
        if (!transient(cause)) {
          return fault("writer_defect");
        }
        return pauseMs ? missed(version) : fault("renewal_unconfirmed");
      };
      const checked = work.pipe(
        Effect.matchEffect({
          onFailure: (cause) => Effect.as(failed(cause), false),
          onSuccess: () => Effect.succeed(true),
        })
      );
      if (!pauseMs) {
        return checked.pipe(
          Effect.timeoutOrElse({
            duration: renewMs,
            orElse: () => Effect.as(fault("renewal_unconfirmed"), false),
          })
        );
      }
      return Effect.raceFirst(
        checked,
        Effect.sleep(renewMs).pipe(
          Effect.andThen(missed(version)),
          Effect.as(false)
        )
      );
    });
  const verified = check(acquired);
  const observed = lookAtLease(acquired);
  const held = (work: typeof verified | typeof observed) =>
    attempt(work).pipe(Effect.map((ok) => ok && (!pauseMs || fresh())));
  const renewal = renew(acquired, ttlMs);
  const beat = Effect.gen(function* heartbeat() {
    while (!stopped()) {
      if (!suspended) {
        yield* pauseMs
          ? Effect.raceFirst(Effect.sleep(renewMs), Deferred.await(wake))
          : Effect.sleep(renewMs);
      }
      if (stopped()) {
        return;
      }
      if (pauseMs && remaining() <= 0) {
        return yield* expired;
      }
      const started = now();
      const recovering = suspended;
      const ok = yield* attempt(
        options.heartbeat
          ? Effect.provideService(
              renewal,
              SqlClient.SqlClient,
              options.heartbeat
            )
          : renewal
      );
      if (stopped()) {
        return;
      }
      if (pauseMs && remaining() <= 0) {
        return yield* expired;
      }
      if (
        !ok ||
        (pauseMs && (now() - started >= interval || (suspended && !recovering)))
      ) {
        suspend();
        yield* Effect.sleep(retryMs);
        continue;
      }
      // A stalled heartbeat can cross the freshness deadline without
      // another task running suspend() before the renewal succeeds.
      if (pauseMs && (suspended || now() >= due())) {
        pauses += 1;
      }
      confirmed = started;
      epoch += 1;
      suspended = false;
      wake = Deferred.makeUnsafe<undefined>();
      options.report(remaining());
      publish();
      notify();
    }
  }).pipe(Effect.catchCause(() => fault("writer_defect")));
  options.report(remaining());
  publish();
  return {
    beat,
    token,
    fresh,
    wait,
    next: waitForProof(true),
    ready: held(verified),
    /** `ready` for a look that lets nothing through. It takes no lock. */
    look: held(observed),
    shared,
    retire: Effect.sync(() => {
      retiring = true;
      publish();
      notify();
    }),
    close: () => {
      if (shared) {
        Atomics.store(shared, 0, 0n);
      }
    },
  };
};
