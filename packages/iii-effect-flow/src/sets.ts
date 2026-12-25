// Sets: records started together, and `done` once every one has ended or failed. The set's row is
// written first with every member and its data, so a start cut off halfway is finished by a sweep
// and a set never closes on the part written so far. Closing is claimed with a lease that
// expires; `done` gets a key that is the same on every attempt, so it takes effect once where the
// function it calls honours keys, and runs again after a crash or a failure until it succeeds.
import { Clock, Effect, Option } from "effect";
import { failureKind } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import type { FlowOptions, Member } from "./declare.ts";
import {
  dataOf,
  holds,
  millis,
  neverStarted,
  newToken,
  whileHeld,
} from "./runtime.ts";
import type { Runtime } from "./runtime.ts";
import type { SetRow, Stored } from "./store.ts";

const CLOSE_TIMEOUT = "10 minutes";
/** A set still starting after this long was cut off: a sweep finishes it. */
const STARTING_GRACE = 10_000;

export const makeSets = <D, S extends string, R>(
  rt: Runtime<D, R>,
  options: FlowOptions<D, S, R>
) => {
  const fresh = (
    key: string,
    data: Stored["data"],
    set: string,
    now: number
  ): Stored => ({
    attempts: 0,
    data,
    enteredAt: now,
    history: [{ at: now, stage: options.start }],
    key,
    set,
    stage: options.start,
    v: rt.version,
    visit: 1,
  });

  /** Write the members not written yet, open the set, and attend to each member. */
  const complete = (row: SetRow) =>
    Effect.gen(function* completeSet() {
      const now = yield* Clock.currentTimeMillis;
      let created = 0;
      for (const member of row.members) {
        if (
          yield* rt.store.create(fresh(member.key, member.data, row.set, now))
        ) {
          created += 1;
        }
      }
      if (row.state === "starting") {
        yield* rt.store.swapSet(row, { ...row, state: "open" });
      }
      for (const member of row.members) {
        const record = yield* rt.store.get(member.key);
        if (Option.isSome(record) && record.value.endedAt === undefined) {
          yield* rt.attend(record.value);
        }
      }
      return created;
    });

  /** Run `done` once the set is open and every member has ended; claimed, so one process runs it. */
  const close = (row: SetRow): Effect.Effect<void, unknown, R | IIIWorker> =>
    Effect.gen(function* closeSet() {
      const done = options.set?.done;
      const now = yield* Clock.currentTimeMillis;
      const finished = row.members.every((member) =>
        row.ended.includes(member.key)
      );
      if (
        done === undefined ||
        row.state !== "open" ||
        !finished ||
        (row.retryAt ?? 0) > now
      ) {
        return;
      }
      if (holds(rt, row.closing, now)) {
        return;
      }
      const mine = newToken(rt);
      rt.running.add(mine);
      yield* closeClaimed(row, now, done, mine).pipe(
        Effect.ensuring(Effect.sync(() => rt.running.delete(mine)))
      );
    });

  const closeClaimed = (
    row: SetRow,
    now: number,
    done: NonNullable<FlowOptions<D, S, R>["set"]>["done"],
    mine: string
  ) =>
    Effect.gen(function* closeOnce() {
      const claimed: SetRow = {
        ...row,
        closing: { owner: mine, until: now + rt.leaseMillis },
      };
      if (!(yield* rt.store.swapSet(row, claimed))) {
        return;
      }
      const renew = (until: number) =>
        settle(mine, row.set, (stored) => ({
          ...stored,
          closing: { owner: mine, until },
        }));
      // Reading the members is part of the work: one that cannot be read fails this close, which
      // is then tried again after its pause like a failed `done`.
      const work = Effect.gen(function* readAndClose() {
        const members: Member<D>[] = [];
        for (const { key } of row.members) {
          const record = yield* rt.store.get(key);
          if (Option.isSome(record)) {
            members.push({
              data: yield* dataOf(rt, record.value),
              failed: record.value.failed !== undefined,
              key,
              stage: record.value.stage,
            });
          }
        }
        yield* done(row.set, members, {
          idempotencyKey: `${rt.id}/set/${row.set}`,
        });
      }).pipe(Effect.timeout(millis(options.set?.timeout ?? CLOSE_TIMEOUT)));
      const result = yield* whileHeld(
        rt,
        now + rt.leaseMillis,
        renew,
        work
      ).pipe(Effect.exit);
      if (result._tag === "Failure") {
        yield* Effect.logWarning(
          `${rt.id}: closing set ${row.set} failed: ${failureKind(result.cause)}`
        );
      }
      const closedAt = yield* Clock.currentTimeMillis;
      // Settled against the row as stored now: a renewal still in flight when `done` ended may
      // have changed it since this process last wrote it.
      yield* settle(mine, row.set, (stored) => {
        const { closing: _claim, ...unclaimed } = stored;
        if (result._tag === "Success") {
          return { ...unclaimed, closedAt, state: "closed" };
        }
        // It never started, its claim written too late: not a try, so soon again.
        if (neverStarted(result.cause)) {
          return { ...unclaimed, retryAt: closedAt + 1000 };
        }
        return {
          ...unclaimed,
          attempts: stored.attempts + 1,
          retryAt: closedAt + 1000 * 2 ** Math.min(stored.attempts, 8),
        };
      });
    });

  /** Replace this process's claim on a set's row with `next(row)`, reading again if the row moved. */
  const settle = (mine: string, set: string, change: (row: SetRow) => SetRow) =>
    Effect.gen(function* settleClaim() {
      for (let round = 0; round < 16; round += 1) {
        const found = yield* rt.store.getSet(set);
        if (Option.isNone(found) || found.value.closing?.owner !== mine) {
          return false;
        }
        const settled = change(found.value);
        if (yield* rt.store.swapSet(found.value, settled)) {
          return true;
        }
      }
      yield* Effect.logWarning(
        `${rt.id}: set ${set}: gave up writing its row after 16 tries, others writing it each time`
      );
      return false;
    });

  /** Members that ended or gave up without being counted (their count was lost): count them now. */
  const recount = (row: SetRow) =>
    Effect.gen(function* recountSet() {
      const missing: string[] = [];
      for (const { key } of row.members) {
        if (!row.ended.includes(key)) {
          const record = yield* rt.store.get(key);
          if (
            Option.isSome(record) &&
            (record.value.endedAt !== undefined ||
              record.value.failed !== undefined)
          ) {
            missing.push(key);
          }
        }
      }
      if (missing.length === 0) {
        return row;
      }
      const counted: SetRow = { ...row, ended: [...row.ended, ...missing] };
      return (yield* rt.store.swapSet(row, counted)) ? counted : row;
    });

  /** Count a member as ended, and close the set when it was the last. Safe to repeat. */
  const memberEnded = (set: string, key: string) =>
    Effect.gen(function* countMember() {
      for (let round = 0; round < 16; round += 1) {
        const found = yield* rt.store.getSet(set);
        if (Option.isNone(found)) {
          return;
        }
        const row = found.value;
        if (row.ended.includes(key)) {
          // Counted already: start a close only if this set may close now, not on every look.
          if (
            row.state === "open" &&
            row.members.every((member) => row.ended.includes(member.key))
          ) {
            closeLater(row);
          }
          return;
        }
        const counted: SetRow = { ...row, ended: [...row.ended, key] };
        if (yield* rt.store.swapSet(row, counted)) {
          closeLater(counted);
          return;
        }
      }
      yield* Effect.logWarning(
        `${rt.id}: set ${set}: gave up counting ${key} after 16 tries, others writing the row each time; a sweep counts it again`
      );
    });

  /**
   * Close in the background: `done` may take minutes, and neither a member's try nor a sweep waits
   * for it (a sweep would cut it off at its per-record bound and run it again).
   */
  const closeLater = (row: SetRow) => {
    rt.fork(
      close(row).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(`${rt.id}: set ${row.set}: ${failureKind(cause)}`)
        )
      )
    );
  };

  /** Start a set: its row, with every member, first; then the members. The same set again starts nothing new. */
  const startMany = (
    set: string,
    items: readonly { readonly key: string; readonly data: D }[]
  ) =>
    Effect.gen(function* startSet() {
      const members: { key: string; data: Stored["data"] }[] = [];
      for (const item of items) {
        members.push({ data: yield* rt.encode(item.data), key: item.key });
      }
      const now = yield* Clock.currentTimeMillis;
      const row: SetRow = {
        attempts: 0,
        ended: [],
        members,
        set,
        startedAt: now,
        state: "starting",
      };
      const there = yield* rt.store.createSet(row);
      return yield* complete(Option.getOrElse(there, () => row));
    });

  /** The sets' part of a sweep: finish starts cut off, close what is due, delete what outlived `keep`. */
  const sweepSets = (keep: number) =>
    Effect.gen(function* sweepAllSets() {
      const now = yield* Clock.currentTimeMillis;
      for (const row of yield* rt.store.listSets) {
        const handled = Effect.gen(function* oneSet() {
          if (
            row.state === "starting" &&
            now - row.startedAt > STARTING_GRACE
          ) {
            yield* complete(row);
          } else if (row.state === "open") {
            closeLater(yield* recount(row));
          } else if (
            row.state === "closed" &&
            (row.closedAt ?? now) + keep < now
          ) {
            for (const { key } of row.members) {
              yield* rt.store.removeEverywhere(key);
            }
            yield* rt.store.removeSet(row.set);
          }
        });
        yield* handled.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(`${rt.id}: set ${row.set}: ${failureKind(cause)}`)
          )
        );
      }
    });

  return { memberEnded, startMany, sweepSets };
};
