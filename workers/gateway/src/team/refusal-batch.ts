// Refused requests wait here for the next pass over the usage records, which
// writes many in one transaction. Each used to have one of its own, watched like
// a booking, so a writer that only refused could end itself over them.
import type { Delivery } from "ledger/contracts";

import type { coverage } from "./usage-coverage.ts";

/** As many as one transaction takes. */
const perWrite = 64;
const most = 4096;

export interface RefusedRow {
  readonly delivery: Delivery;
  readonly caller: string;
}

export const refusalBatch = (
  history: Pick<
    ReturnType<typeof coverage>,
    "arrived" | "expect" | "lose" | "openFrom"
  >
) => {
  const rows: RefusedRow[] = [];
  const bucketOf = (row: RefusedRow) => row.delivery.turn.bucket;
  const remove = (gone: ReadonlySet<RefusedRow>) => {
    for (const row of gone) {
      history.arrived(bucketOf(row));
    }
    const left = rows.filter((row) => !gone.has(row));
    rows.splice(0, rows.length, ...left);
  };
  return {
    /** The quarter a refusal at this moment belongs to. One that is closed for
     * good stays as it is, so a late one counts in the first that is open. */
    quarter: history.openFrom,
    /** False if there was no room, so an older one is lost. Refusals because the
     * pool was full go first: only those for full accounts are demand. */
    add(row: RefusedRow) {
      history.expect(row.delivery.turn);
      rows.push(row);
      if (rows.length <= most) {
        return true;
      }
      const lost =
        rows.find(({ delivery }) => delivery.turn.status !== "denied") ??
        rows[0];
      if (lost) {
        // Its quarter must not claim to be complete.
        history.lose(bucketOf(lost));
        remove(new Set([lost]));
      }
      return false;
    },
    /** The oldest ones, all of one quarter. */
    next() {
      const [first] = rows;
      if (!first) {
        return;
      }
      const bucket = bucketOf(first);
      const some = rows
        .filter((row) => bucketOf(row) === bucket)
        .slice(0, perWrite);
      return { bucket, rows: some };
    },
    written(done: readonly RefusedRow[]) {
      remove(new Set(done));
    },
  };
};
