// Mutual exclusion across workers on iii's `state` worker: a claim under one key, taken and given
// back with compare-and-set. State has no TTL, so the claim carries its own expiry.
import { Clock, Duration, Effect, Option, Random, Schema } from "effect";
import { call, failureName } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";
import { stateGet, stateSwap, stateTake } from "iii-effect/state";

/** The lock was still held by another worker when `timeout` ran out. */
export class LockTimeout extends Schema.TaggedError<LockTimeout>()(
  "LockTimeout",
  { key: Schema.String, scope: Schema.String }
) {}

/** Where the lock lives, how long a claim lasts and how waiters wait. */
export interface LockOptions {
  /** The state scope that holds the lock's key. */
  readonly scope: string;
  /**
   * How long a claim lasts. Once it has passed, another worker may take the lock even though the
   * holder is still running: keep the section well inside it.
   */
  readonly lease: Duration.Input;
  /** How often a waiter tries again, jittered by half either way; default 50 ms. */
  readonly poll?: Duration.Input;
  /** How long to wait before failing with `LockTimeout`, checked between tries; default forever. */
  readonly timeout?: Duration.Input;
}

// Stored as JSON so the console shows who holds the lock and until when (the holder's clock).
// A released lock holds `FREE`, an expired claim anyone may take over.
const Claim = Schema.Struct({
  holder: Schema.NullOr(Schema.String),
  until: Schema.Finite,
});
const FREE = { holder: null, until: 0 };

const readClaim = Schema.decodeUnknownOption(Claim);

// Claims and releases run where nothing can interrupt them, so each gets a bound of its own.
const CALL_TIMEOUT = "2 seconds";

interface Target {
  readonly key: string;
  readonly scope: string;
}

const swap = (at: Target, value: unknown, expected?: unknown) =>
  call(
    stateSwap,
    { ...at, value, ...(expected === undefined ? {} : { expected }) },
    { timeout: CALL_TIMEOUT }
  );

// Whether the key held a claim when this lock last looked: then it holds `FREE` or a claim, so
// the first try expects `FREE` instead of nothing and a free lock costs one call, not two.
interface Seen {
  used: boolean;
}

// One try: take a free key, or take over a claim whose lease has passed. A claim already holding
// our own id is one an earlier try made before its answer timed out: its lease started then, so it
// is renewed like a takeover rather than used as found.
const tryTake = (at: Target, holder: string, lease: number, seen: Seen) =>
  Effect.gen(function* takeOnce() {
    const now = yield* Clock.currentTimeMillis;
    const mine = { holder, until: now + lease };
    const guess = seen.used ? FREE : undefined;
    const first = yield* swap(at, mine, guess);
    if (first.swapped) {
      seen.used = true;
      return Option.some<typeof Claim.Type>(mine);
    }
    const current = first.current ?? null;
    if (current === null) {
      if (guess === undefined) {
        return Option.none();
      }
      // Nothing stored after all (a new store, the key removed): take it as a new key.
      const fresh = yield* swap(at, mine);
      return fresh.swapped
        ? Option.some<typeof Claim.Type>(mine)
        : Option.none();
    }
    seen.used = true;
    const claim = readClaim(current);
    if (Option.isNone(claim)) {
      return yield* Effect.die(
        new Error(
          `${at.scope}/${at.key} holds something that is not a lock claim`
        )
      );
    }
    if (claim.value.holder !== holder && claim.value.until > now) {
      return Option.none();
    }
    const takeover = yield* swap(at, mine, current);
    return takeover.swapped
      ? Option.some<typeof Claim.Type>(mine)
      : Option.none();
  }).pipe(
    // A timed-out claim may have landed: the next try finds it by our id.
    Effect.catchIf(
      (failed) => failed.code === "TIMEOUT",
      () => Effect.succeed(Option.none<typeof Claim.Type>())
    )
  );

// Give back only our own claim: a compare-and-set against exactly what we stored. A failed
// release is only logged, since the claim expires by itself after the lease.
const release = (at: Target, claim: typeof Claim.Type) =>
  swap(at, FREE, claim).pipe(
    Effect.flatMap((result) =>
      result.swapped
        ? Effect.void
        : Effect.logWarning(
            `lock ${at.scope}/${at.key} was taken over after its lease ran out`
          )
    ),
    Effect.catchTag("CallFailed", (failed) =>
      Effect.logWarning(
        `releasing lock ${at.scope}/${at.key} failed: ${failureName(failed)}`
      )
    )
  );

// A waiter that gives up (timeout, interruption, a failed call) may own a claim that landed behind
// a timed-out answer: give back whatever claim holds its id, so it does not block for a lease.
const abandon = (at: Target, holder: string) =>
  call(stateGet, at, { timeout: CALL_TIMEOUT }).pipe(
    Effect.flatMap((current) => {
      const claim = readClaim(current);
      return Option.isSome(claim) && claim.value.holder === holder
        ? swap(at, FREE, current)
        : Effect.void;
    }),
    Effect.ignore
  );

/**
 * Deletes the lock `key` when nobody holds it: a free lock and no lock are the same to a waiter. One
 * taken in the moment between the two calls is deleted with it, so only for a lock that saves work.
 */
export const dropLock = (key: string, scope: string) =>
  swap({ key, scope }, null, FREE).pipe(
    Effect.flatMap(({ swapped }) =>
      swapped
        ? Effect.asVoid(
            call(stateTake, { key, scope }, { timeout: CALL_TIMEOUT })
          )
        : Effect.void
    )
  );

/**
 * Run `self` while holding the lock `key` in `options.scope`, then give it back. Waiters poll and
 * the lock is not fair. A holder that outlives its lease loses the lock without knowing: another
 * worker may enter while it still runs, and its release then leaves the new claim alone. Expiry
 * compares the holder's clock with the waiter's, so clock skew between hosts shortens or stretches
 * the lease. Each claim and release call times out after 2 seconds: a timed-out claim counts as
 * busy and is tried again (found by its holder id and renewed if it had landed, given back if the
 * waiter then gives up), a timed-out release is logged and not retried: it may have freed the lock
 * already, else the claim expires with its lease. Keep the returned function to
 * lock again: it remembers the key was used, which saves a call on every later acquisition.
 */
export const withLock = (key: string, options: LockOptions) => {
  const seen: Seen = { used: false };
  return <A, E, R>(
    self: Effect.Effect<A, E, R>
  ): Effect.Effect<A, E | LockTimeout | CallFailed, R | IIIWorker> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* holdLock() {
        const at = { key, scope: options.scope };
        const lease = Duration.toMillis(options.lease);
        if (!Number.isFinite(lease) || lease <= 0) {
          return yield* Effect.die(
            new Error(
              `lease of lock ${at.scope}/${key} must be finite and positive`
            )
          );
        }
        const poll = Duration.toMillis(options.poll ?? "50 millis");
        const holder = crypto.randomUUID();
        const started = yield* Clock.currentTimeMillis;
        const deadline =
          options.timeout === undefined
            ? Number.POSITIVE_INFINITY
            : started + Duration.toMillis(options.timeout);

        const claim = yield* Effect.gen(function* waitForLock() {
          let taken = yield* tryTake(at, holder, lease, seen);
          while (Option.isNone(taken)) {
            if ((yield* Clock.currentTimeMillis) >= deadline) {
              return yield* new LockTimeout(at);
            }
            const jitter = yield* Random.nextBetween(0.5, 1.5);
            // Only the wait is interruptible: a claim once made is always used and given back.
            yield* restore(Effect.sleep(Duration.millis(poll * jitter)));
            taken = yield* tryTake(at, holder, lease, seen);
          }
          return taken.value;
        }).pipe(Effect.onError(() => abandon(at, holder)));
        return yield* restore(self).pipe(Effect.ensuring(release(at, claim)));
      })
    );
};
