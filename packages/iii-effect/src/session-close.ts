// How a session ends, with any number of copies and any of them dying at any point. Three
// compare-and-set steps on the stored value, then a delete:
//
//   open ──claim──▶ closing ──emit, then mark──▶ gone ──delete──▶ (absent)
//
// The claim is the commit point: whoever swaps the open record for a closing one emits it, and
// from then on the record is frozen. A closing or gone record older than `LEASE` belongs to a
// process that died (or lost the store for that long): anyone who finds it takes it over with
// another compare-and-set and finishes the job. Only a gone marker is ever deleted, and nobody
// writes to one, so the delete (which iii cannot make conditional) never removes a live session:
// a stale delete could only land on a newer session if it reached the store more than `LEASE`
// after it was sent, and the store's call timeout stops that (session-store.ts).
import { Clock, Duration, Effect } from "effect";

import type { CallFailed } from "./errors.ts";
import { closing, gone } from "./session-record.ts";
import type { Claim, End, Gone, Stored } from "./session-record.ts";
import { STORE_TIMEOUT } from "./session-store.ts";
import type { SessionStore } from "./session-store.ts";

/** How long a claim or a gone marker stays its owner's before anyone may take it over. */
export const LEASE = Duration.seconds(30);
const HALF_LEASE = Duration.toMillis(LEASE) / 2;
// The lease must outlast a delete held by the SDK, plus clock differences between hosts.
if (HALF_LEASE <= Duration.toMillis(STORE_TIMEOUT)) {
  throw new Error("LEASE must be well above STORE_TIMEOUT");
}

const MAX_REMEMBERED = 10_000;

/** `done`: nothing left to do here. `retry`: the store failed; try again later. */
export type Step = "done" | "retry";

export interface Closer {
  /** Swap `expected` (open) for `session` claimed with `end`, and emit it if the swap won. */
  readonly claim: (
    session: Stored,
    expected: unknown,
    end: End
  ) => Effect.Effect<
    {
      readonly swapped: boolean;
      readonly current: unknown;
      readonly step: Step;
    },
    CallFailed
  >;
  /** Take over and finish a closing record or gone marker someone left behind. */
  readonly recoverClosing: (
    session: Stored,
    claim: Claim
  ) => Effect.Effect<Step>;
  readonly recoverGone: (marker: Gone) => Effect.Effect<Step>;
  /** Whether a claim or marker made at `at` has outlived its lease. */
  readonly stale: (at: number) => Effect.Effect<boolean>;
}

export const makeCloser = (options: {
  readonly store: SessionStore;
  /** This process: what its claims and markers carry in `by`. */
  readonly owner: string;
  readonly emit: (session: Stored, end: End) => Effect.Effect<void>;
}): Closer => {
  const { store, owner } = options;
  // Sessions this process emitted whose gone marker is not stored yet: never emitted twice here.
  const emitted = new Set<string>();
  const remember = (id: string) => {
    emitted.add(id);
    // Bounded: an entry outlives its marker only while the store is away.
    for (const old of emitted) {
      if (emitted.size <= MAX_REMEMBERED) {
        break;
      }
      emitted.delete(old);
    }
  };
  const now = Clock.currentTimeMillis;

  const remove = (key: string, at: number) =>
    Effect.gen(function* deleteMarker() {
      // A delete sent late could land on a newer session: past half the lease, leave it to
      // whoever takes the marker over.
      if ((yield* now) - at >= HALF_LEASE) {
        return "retry" as const;
      }
      yield* store.delete(key);
      return "done" as const;
    });

  /** Emit `frozen` (claimed by this process) unless done before, mark it gone, delete it. */
  const finish = (frozen: Stored, claim: Claim): Effect.Effect<Step> =>
    Effect.gen(function* finishClose() {
      if (!emitted.has(frozen.id)) {
        // Past half its lease the claim may be taken over: emitting now could emit twice.
        if ((yield* now) - claim.at >= HALF_LEASE) {
          return "retry" as const;
        }
        yield* options.emit(frozen, claim.end);
        remember(frozen.id);
      }
      const at = yield* now;
      const marked = yield* store.swap(
        frozen.key,
        frozen,
        gone(frozen, owner, at)
      );
      // Either way it is out: marked here, or taken over (and emitted again) by someone who
      // thought this process dead.
      emitted.delete(frozen.id);
      return marked.swapped ? yield* remove(frozen.key, at) : ("done" as const);
    }).pipe(Effect.catch(() => Effect.succeed("retry" as const)));

  return {
    claim: (session, expected, end) =>
      Effect.gen(function* claimSession() {
        const claim: Claim = { at: yield* now, by: owner, end };
        const frozen = closing(session, claim);
        const swap = yield* store.swap(session.key, expected, frozen);
        const step = swap.swapped
          ? yield* finish(frozen, claim)
          : ("done" as const);
        return { current: swap.current, step, swapped: swap.swapped };
      }).pipe(
        // From the claim to the delete nothing stops it (each store call has its timeout): an
        // interrupted close would leave an emitted session for another copy to emit again.
        Effect.uninterruptible
      ),
    recoverClosing: (session, claim) =>
      Effect.gen(function* recover() {
        // Emitted here already (the marker failed): only the marker is left to write.
        if (emitted.has(session.id)) {
          return yield* finish(session, claim);
        }
        // Anyone's stale claim, this process's too (its answer may have been lost): claimed
        // afresh, so the lease runs from now.
        const taken: Claim = { at: yield* now, by: owner, end: claim.end };
        const frozen = closing(session, taken);
        const swap = yield* store.swap(session.key, session, frozen);
        return swap.swapped ? yield* finish(frozen, taken) : ("done" as const);
      }).pipe(
        Effect.catch(() => Effect.succeed("retry" as const)),
        Effect.uninterruptible
      ),
    recoverGone: (marker) =>
      Effect.gen(function* recoverMarker() {
        const at = yield* now;
        const swap = yield* store.swap(marker.key, marker, {
          ...marker,
          at,
          by: owner,
        });
        return swap.swapped ? yield* remove(marker.key, at) : ("done" as const);
      }).pipe(Effect.catch(() => Effect.succeed("retry" as const))),
    stale: (at) =>
      now.pipe(
        Effect.map((current) => current - at >= Duration.toMillis(LEASE))
      ),
  };
};
