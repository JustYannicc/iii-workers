// One key's look for changes(): read the key's two records, ask the service what changed since
// its cursor, raise each due change through the engine, and move the cursor once nothing behind it
// is due. The records are `changes-store.ts`, the claims and raises `changes-raise.ts`, and how a
// look ends `changes-settle.ts`.
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { clearRecordsInLook } from "./changes-forget.ts";
import { raiseDue } from "./changes-raise.ts";
import { newReport, settle, startHere } from "./changes-settle.ts";
import type { Change, Poll, PollFailed } from "./changes-shapes.ts";
import { recordsIn } from "./changes-store.ts";
import { isSameAccount } from "./owner.ts";

/** What a look needs from changes(). */
export interface LookDeps<C extends Change, R, RE> {
  readonly event: FunctionSpec<C, C, never>;
  readonly route: (change: C) => FunctionSpec<C, C, never>;
  /** The record's key for the key "", and the prefix of the others'. */
  readonly key: string;
  readonly scope: string;
  /** Whether to look now: something observes, or the worker looks regardless. */
  readonly due: Effect.Effect<boolean, never, IIIWorker>;
  readonly attempts: Effect.Effect<number, never, RE>;
  readonly dueLimit: Effect.Effect<number, never, RE>;
  readonly raisesPerLook: Effect.Effect<number, never, RE>;
  readonly poll: (
    cursor: string | undefined,
    key: string
  ) => Effect.Effect<Poll<C>, PollFailed, R>;
}

/** The look of one key, as an Effect per key. */
export const lookOf = <C extends Change, R, RE>(deps: LookDeps<C, R, RE>) => {
  const { event, scope } = deps;
  const open = recordsIn(scope);

  return (at: string) =>
    Effect.gen(function* lookOnce() {
      const log = yield* EvlogLogger;
      log.set({ changes: { event: event.id } });
      const report = yield* newReport;
      if (!(yield* deps.due)) {
        return report.done({
          emitted: 0,
          more: false,
          skipped: "nobody observes",
        });
      }
      const records = yield* open(deps.key, at);
      if (records.state === "stale") {
        // A reset came between this look's two reads, and another look started again after it:
        // that one carries on. This one asks the service nothing.
        report.codes.push("another_copy");
        return report.done({ emitted: 0, more: false });
      }
      if (records.state === "unreadable") {
        report.codes.push("record_unreadable");
        log.set({
          changes: {
            record_unreadable: `${scope}/${records.placeKey}: clear it with ${event.id}::poll::reset`,
          },
        });
        return report.done({ emitted: 0, more: false });
      }
      const found = yield* deps.poll(records.cursor, at);
      report.own.push(...(found.said ?? []));
      log.set({
        changes: { found: found.changes.length, more: found.more === true },
      });
      if (found.unreadable !== undefined && found.unreadable.length > 0) {
        report.codes.push("unreadable");
        log.set({ changes: { unreadable: [...found.unreadable] } });
      }
      if (
        records.owner !== undefined &&
        found.owner !== undefined &&
        !isSameAccount(records.owner, found.owner)
      ) {
        // Another account under the name this cursor was read by: what it found from there means
        // nothing, so it is dropped, and the key starts from now at the next look, a moment on.
        yield* clearRecordsInLook(scope, records.placeKey);
        report.codes.push("restarted");
        return report.done({
          emitted: 0,
          more: true,
          restarted: "account_changed",
        });
      }
      if (records.cursor === undefined || found.restarted !== undefined) {
        return yield* startHere(found, records, report);
      }
      const dueLimit = yield* deps.dueLimit;
      const look = yield* raiseDue(found.changes, {
        attempts: yield* deps.attempts,
        due: records.due,
        limit: dueLimit,
        most: yield* deps.raisesPerLook,
        route: deps.route,
        save: records.saveDue,
        token: randomUUID(),
      });
      report.given.push(...look.gaveUp);
      if (report.given.length > 0) {
        report.codes.push("gave_up");
      }
      return yield* settle(found, look, records, report, dueLimit);
    });
};
