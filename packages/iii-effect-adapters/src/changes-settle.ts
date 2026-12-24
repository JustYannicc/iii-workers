// How a look ends for changes(): a starting point recorded, or the cursor moved past what was
// raised, or held with the due list kept; and what the look says, gathered as it goes.
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";

import { pendingIn } from "./changes-raise.ts";
import type { Raised } from "./changes-raise.ts";
import { keptFor } from "./changes-record.ts";
import type {
  Change,
  LookOutput,
  Poll,
  ProblemCode,
} from "./changes-shapes.ts";
import { inTurn, unwrittenCode } from "./changes-store.ts";
import type { Records } from "./changes-store.ts";

/** What a look says, gathered as it goes. */
export interface Report {
  readonly codes: ProblemCode[];
  readonly own: string[];
  readonly given: string[];
  readonly done: (output: LookOutput) => LookOutput;
}

/** The cursor a poll answered, with whose it is when the poll said. */
const placeOf = ({ cursor, owner }: Pick<Poll<Change>, "cursor" | "owner">) =>
  owner === undefined ? { cursor } : { cursor, owner };

/** A report that writes what the look says to its wide event when it is done. */
export const newReport = Effect.gen(function* newReport() {
  const log = yield* EvlogLogger;
  const codes: ProblemCode[] = [];
  const own: string[] = [];
  const given: string[] = [];
  return {
    codes,
    done: (output) => {
      const coded = codes.length === 0 ? output : { ...output, codes };
      const gave = given.length === 0 ? coded : { ...coded, gave_up: given };
      const said = own.length === 0 ? gave : { ...gave, said: own };
      log.set({ changes: { ...said } });
      return said;
    },
    given,
    own,
  } satisfies Report;
});

/**
 * A starting point: what exists now is recorded and nothing is raised for it. A first look writes
 * the due list first, planned from the cursor about to be written: a crash between the two leaves
 * no cursor, and the next look starts again. A restart has a cursor and its due list already, so it
 * writes as a settled look does, the cursor first: a crash between the two leaves a due list
 * planned from an older cursor, read as empty. Either way there is never a cursor without a due
 * list, nor a due list planned from a newer cursor than the one beside it.
 */
export const startHere = <C extends Change>(
  found: Poll<C>,
  records: Records,
  report: Report
) =>
  Effect.gen(function* startFromNow() {
    const { restarted } = found;
    if (restarted !== undefined) {
      report.codes.push("restarted");
    }
    report.codes.push("starting_point");
    const recorded = yield* records.cursor === undefined
      ? inTurn(records.startDue({}), records.savePlace(placeOf(found)))
      : inTurn(records.savePlace(placeOf(found)), records.saveDue({}));
    if (recorded !== "written") {
      report.codes.push(unwrittenCode(recorded));
    }
    return restarted === undefined
      ? report.done({
          emitted: 0,
          // A first read that pages (a full read for a token) reads on at once.
          more: found.more === true,
          skipped: "first poll: starting from now",
        })
      : report.done({ emitted: 0, more: found.more === true, restarted });
  });

/** After the raises: the cursor moves when nothing behind it is due, else it is held with the due list kept. */
export const settle = <C extends Change>(
  found: Poll<C>,
  look: Raised,
  records: Records,
  report: Report,
  dueLimit: number
) =>
  Effect.gen(function* settleLook() {
    const log = yield* EvlogLogger;
    const emitted = look.raised.length;
    if (look.overtaken !== undefined) {
      // A claim was not written: another copy wrote the due list since this look read it, and
      // carries on from there (another_copy), or state did not answer (not_recorded).
      report.codes.push(unwrittenCode(look.overtaken));
      return report.done({ emitted, more: false });
    }
    if (look.failed.length === 0 && !look.more && !look.full) {
      // Nothing behind the cursor is due: it moves on, and the due list empties.
      const moved = yield* inTurn(
        records.savePlace(placeOf(found)),
        records.saveDue({})
      );
      if (moved === "written") {
        return report.done({ emitted, more: found.more === true });
      }
      report.codes.push(unwrittenCode(moved));
      log.set({ changes: { not_recorded: look.raised } });
      return report.done({ emitted, more: false });
    }
    // Held: the cursor stays, and the due list keeps what was raised, tried and given up on. A
    // write that fails is said: what it held (raised marks, a try given back) is dropped, and the
    // next look raises those again under claims of their own.
    const kept = yield* records.saveDue(keptFor(look.due, found.changes));
    if (kept !== "written") {
      report.codes.push(unwrittenCode(kept));
      log.set({ changes: { not_recorded: look.raised } });
    }
    const failures = new Set(
      look.failed.map(({ landed }) =>
        landed ? ("raise_failed" as const) : ("raise_refused" as const)
      )
    );
    report.codes.push(...failures, ...(look.more ? ["more_due" as const] : []));
    const waiting = pendingIn(look.due);
    log.set({ changes: { due: waiting } });
    if (look.full || waiting >= dueLimit) {
      report.codes.push("due_full");
    }
    return report.done({ emitted, more: look.more });
  });
