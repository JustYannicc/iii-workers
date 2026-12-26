// One try of a work stage: `<id>::<stage>`'s handler. The lease is taken, and the try counted,
// before the stage's code runs, so a try cut off by a crash counts. The lease is renewed while the
// try runs; another process waits for it to expire before it tries again.
import { Clock, Effect, Option } from "effect";
import type { Cause } from "effect";
import { failureKind } from "iii-effect";

import { isWork } from "./declare.ts";
import type { WorkStage } from "./declare.ts";
import { MoveRefusedError } from "./refused.ts";
import {
  contextOf,
  dataOf,
  giveUp,
  holds,
  messageOf,
  millis,
  move,
  neverStarted,
  newToken,
  ranAlready,
  same,
  unserved,
  whileHeld,
} from "./runtime.ts";
import type { Runtime, TryInput } from "./runtime.ts";
import type { Stored } from "./store.ts";

/** Tries of one visit refused at their start, their lease written too late, before it gives up. */
const LATE_STARTS = 5;

/** One try of a work stage: `<id>::<stage>`'s handler. The lease is taken before the try is made. */
export const tryStage = <D, R>(
  rt: Runtime<D, R>,
  name: string,
  input: typeof TryInput.Type
) => {
  // The stage's places are held where the try runs, for as long as it runs: a dispatch whose call
  // was given up (the connection dropped) frees nothing a running try still uses.
  const places = rt.places(name);
  return places === undefined
    ? tryWithPlace(rt, name, input)
    : places.withPermits(1)(tryWithPlace(rt, name, input));
};

const tryWithPlace = <D, R>(
  rt: Runtime<D, R>,
  name: string,
  input: typeof TryInput.Type
) =>
  Effect.gen(function* tryOnce() {
    const stage = rt.stages[name];
    if (!isWork(stage)) {
      return "not a work stage";
    }
    const found = yield* rt.store.get(input.key);
    if (Option.isNone(found)) {
      return "gone";
    }
    const record = found.value;
    const now = yield* Clock.currentTimeMillis;
    if (
      record.stage !== name ||
      record.visit !== input.visit ||
      record.endedAt !== undefined
    ) {
      return "moved on";
    }
    if (
      record.failed !== undefined ||
      record.parked === true ||
      holds(rt, record.lease, now)
    ) {
      return "not now";
    }
    if (stage.gate !== undefined) {
      const open = yield* stage.gate.pipe(Effect.orElseSucceed(() => false));
      if (!open) {
        // Parked only as it was read: a try another process started meanwhile keeps its lease.
        yield* rt.store.update(
          record.key,
          (other) =>
            same(record)(other) &&
            other.attempts === record.attempts &&
            !holds(rt, other.lease, now),
          (stored) => {
            const { lease: _lease, ...rest } = stored;
            return { ...rest, parked: true };
          }
        );
        return "parked";
      }
    }
    const limit = stage.attempts ?? 3;
    if (record.attempts >= limit) {
      // Only while the record is as read: another try may have put a late start back and taken
      // the lease since, and giving up then would wipe a lease whose code is running.
      const cutAt = yield* Clock.currentTimeMillis;
      yield* giveUp(
        rt,
        record,
        stage,
        `cut off on its last try`,
        undefined,
        (other) =>
          other.attempts === record.attempts &&
          other.failed === undefined &&
          other.parked !== true &&
          !holds(rt, other.lease, cutAt)
      );
      return "failed";
    }
    const timeout = millis(stage.timeout ?? "10 minutes");
    const mine = newToken(rt);
    // Marked running before the lease is written: a sweep in between sees the lease as held.
    rt.running.add(mine);
    return yield* Effect.gen(function* run() {
      // Read again just before the lease is written: a slow gate must not eat into the lease.
      const takeAt = yield* Clock.currentTimeMillis;
      // Built from the record as stored now, never the copy read before the gate: another try may
      // have written since (given up, parked, counted a late start) with `attempts` back where it was.
      const taken = yield* rt.store.update(
        record.key,
        (other) =>
          same(record)(other) &&
          other.attempts === record.attempts &&
          other.failed === undefined &&
          other.parked !== true &&
          !holds(rt, other.lease, takeAt),
        (stored) => {
          const { retryAt: _retry, ...current } = stored;
          return {
            ...current,
            attempts: stored.attempts + 1,
            lease: { owner: mine, until: takeAt + rt.leaseMillis },
          };
        }
      );
      if (Option.isNone(taken)) {
        return "taken";
      }
      const mineNow = taken.value;
      const data = yield* dataOf(rt, mineNow);
      const ours = (other: Stored) =>
        same(mineNow)(other) &&
        other.attempts === mineNow.attempts &&
        other.lease?.owner === mine;
      const renew = (until: number) =>
        rt.store
          .update(mineNow.key, ours, (stored) => ({
            ...stored,
            lease: { owner: mine, until },
          }))
          .pipe(Effect.map(Option.isSome));
      const result = yield* whileHeld(
        rt,
        takeAt + rt.leaseMillis,
        renew,
        // Built inside, so nothing of the stage runs for a try refused at its start.
        Effect.suspend(() => stage.run(data, contextOf(rt, mineNow))).pipe(
          Effect.timeout(timeout)
        )
      ).pipe(Effect.exit);
      if (result._tag === "Success") {
        const moved = yield* move(rt, mineNow, result.value, mine).pipe(
          Effect.exit
        );
        if (moved._tag === "Success") {
          return moved.value ? result.value.to : "lost its lease";
        }
        // A move the declaration refuses is a bug in the stage, not bad luck: give up at once.
        const refused = moved.cause.reasons.some(
          (reason) =>
            reason._tag === "Fail" && reason.error instanceof MoveRefusedError
        );
        if (refused) {
          yield* giveUp(rt, mineNow, stage, messageOf(moved.cause), mine);
          return "failed";
        }
        return yield* failed(rt, mineNow, stage, moved.cause, mine);
      }
      return yield* failed(rt, mineNow, stage, result.cause, mine);
    }).pipe(Effect.ensuring(Effect.sync(() => rt.running.delete(mine))));
  });

/** Longest pause before trying again a call whose function nobody served. */
const UNSERVED_PAUSE = 30_000;

const failed = <D, R>(
  rt: Runtime<D, R>,
  record: Stored,
  stage: WorkStage<D, string, R>,
  cause: Cause.Cause<unknown>,
  lease: string
) =>
  Effect.gen(function* afterFailure() {
    const reason = messageOf(cause);
    // A try whose call reached no function, or that never started because its lease came too
    // late, did nothing: it does not count, and is tried again soon.
    // One that ran counts whatever else failed beside it: another try would do that part twice.
    const ran = ranAlready(cause, stage.calls);
    const unservedCall = !ran && unserved(cause, stage.calls);
    const late = !ran && !unservedCall && neverStarted(cause);
    const notRun = unservedCall || late;
    // Late starts in a row: a try that did start shows the lease can land in time, and clears it.
    const lateStarts = late ? (record.lateStarts ?? 0) + 1 : undefined;
    const why = unservedCall
      ? "nobody serves the function yet"
      : "it never started, its lease was written too late";
    yield* Effect.logWarning(
      `${rt.id}: ${record.key} failed try ${record.attempts} of ${record.stage}${notRun ? ` (not counted: ${why})` : ""}: ${failureKind(cause)}`
    );
    const isLast = ran || record.attempts >= (stage.attempts ?? 3);
    if (!notRun && isLast) {
      yield* giveUp(rt, record, stage, reason, lease);
      return "failed";
    }
    // A lease that keeps landing too late to start on will not get better by itself: `leaseFor` is
    // too short for how long this state worker takes to write one.
    if (late && (lateStarts ?? 0) >= LATE_STARTS) {
      yield* giveUp(
        rt,
        // As the record stands once this start is not counted.
        { ...record, attempts: record.attempts - 1, lateStarts: LATE_STARTS },
        stage,
        `its lease was written too late to start ${LATE_STARTS} times in a row: leaseFor is too short for this state worker`,
        lease
      );
      return "failed";
    }
    const now = yield* Clock.currentTimeMillis;
    const pause =
      millis(stage.backoff ?? "1 second") * 2 ** (record.attempts - 1);
    const retryAt = now + (notRun ? Math.min(pause, UNSERVED_PAUSE) : pause);
    const { lease: _lease, lateStarts: _lateStarts, ...rest } = record;
    const written = yield* rt.store.update(
      record.key,
      (other) => same(record)(other) && other.lease?.owner === lease,
      () => {
        const next = {
          ...rest,
          attempts: notRun ? record.attempts - 1 : record.attempts,
          retryAt,
        };
        // A late start is counted apart from the stage's tries; any other outcome clears the run.
        return late ? { ...next, lateStarts: lateStarts ?? 1 } : next;
      }
    );
    if (Option.isSome(written)) {
      yield* rt.arm(record.key, retryAt);
    }
    return `try ${record.attempts} failed`;
  });
