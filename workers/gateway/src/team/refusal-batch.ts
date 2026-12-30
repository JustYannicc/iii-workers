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
  /** When it happened, by this machine's clock. */
  readonly at: number;
}

const bucketOf = ({ delivery }: RefusedRow) => delivery.turn.bucket;
const oldest = (
  rows: ReadonlySet<RefusedRow>,
  writing: ReadonlySet<RefusedRow>
) => {
  let found: RefusedRow | undefined;
  for (const row of rows) {
    if (!writing.has(row)) {
      found = row;
      break;
    }
  }
  return found;
};

export const refusalBatch = (
  history: Pick<
    ReturnType<typeof coverage>,
    "arrived" | "expect" | "lose" | "openFrom"
  >
) => {
  // Only refusals for full accounts are demand, so those for a full pool are the
  // first to go. Dropping one costs the same however many wait.
  const demand = new Set<RefusedRow>();
  const others = new Set<RefusedRow>();
  // Handed out to be written. Whether they get a record is open, so they are not
  // dropped meanwhile.
  let writing: ReadonlySet<RefusedRow> = new Set();
  let lost = 0;
  const done = (rows: Iterable<RefusedRow>) => {
    for (const row of rows) {
      if (demand.delete(row) || others.delete(row)) {
        history.arrived(bucketOf(row));
      }
    }
  };
  const lose = (rows: readonly RefusedRow[]) => {
    for (const row of rows) {
      // Its quarter must not claim to be complete.
      history.lose(bucketOf(row));
    }
    lost += rows.length;
    done(rows);
  };
  /** The oldest quarter that still has some waiting. */
  const next = () => {
    let bucket = Infinity;
    for (const rows of [demand, others]) {
      for (const row of rows) {
        bucket = Math.min(bucket, bucketOf(row));
      }
    }
    return bucket === Infinity ? undefined : bucket;
  };
  return {
    /** The quarter a refusal at this moment belongs to. One that is closed for
     * good stays as it is, so a late one counts in the first that is open. */
    quarter: history.openFrom,
    add(row: RefusedRow) {
      history.expect(row.delivery.turn);
      (row.delivery.turn.status === "denied" ? demand : others).add(row);
      if (demand.size + others.size > most) {
        const gone = oldest(others, writing) ?? oldest(demand, writing);
        lose(gone ? [gone] : []);
      }
    },
    next,
    /** Some of this quarter, as many as one transaction takes. */
    of(bucket: number) {
      const rows: RefusedRow[] = [];
      for (const waiting of [demand, others]) {
        for (const row of waiting) {
          if (rows.length < perWrite && bucketOf(row) === bucket) {
            rows.push(row);
          }
        }
      }
      writing = new Set(rows);
      return rows;
    },
    /** These have their record. */
    done,
    /** These never get one. */
    lose,
    /** One that belongs to no model, so no quarter misses it. */
    skip() {
      lost += 1;
    },
    /** One of this quarter that cannot even be written down. */
    unknown(bucket: number) {
      history.lose(bucket);
      lost += 1;
    },
    /** How many never get a record, since this was last asked. */
    lost(ending: boolean) {
      if (ending) {
        lose([...demand, ...others]);
      }
      const count = lost;
      lost = 0;
      return count;
    },
  };
};
