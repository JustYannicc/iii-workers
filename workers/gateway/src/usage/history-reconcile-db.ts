import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { saveReconciledPage, transaction } from "./history-db.ts";
import type { Cursor, HistoryEvent } from "./history-db.ts";
import type { Interval } from "./history-queries.ts";

const decodeClaim = Schema.decodeUnknownSync(
  Schema.Struct({
    day: Schema.String,
    through: Schema.String,
    before_ms: Schema.NullOr(Schema.Int),
    before_id: Schema.NullOr(Schema.Int),
  })
);

export const claimSweep = (
  db: DatabaseSync,
  sweep: string,
  start: string,
  through: string,
  claim: string,
  claimUntil: number,
  now: number,
  checkedBefore: number
) => {
  const row = db
    .prepare(`
      INSERT INTO history_reconcile(source, day, through, claim, claim_until)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET day = coalesce(day, excluded.day),
        through = coalesce(through, excluded.through), claim = excluded.claim,
        claim_until = excluded.claim_until
      WHERE (claim_until IS NULL OR claim_until <= ?) AND
        (day IS NOT NULL OR checked IS NULL OR checked <= ?)
      RETURNING day, through, before_ms, before_id
    `)
    .get(sweep, start, through, claim, claimUntil, now, checkedBefore);
  return row === undefined ? undefined : decodeClaim(row);
};

export const countEvents = (
  db: DatabaseSync,
  source: string,
  { from, to }: Interval
) =>
  Number(
    db
      .prepare(
        "SELECT count(*) AS calls FROM events WHERE source = ? AND at >= ? AND at < ?"
      )
      .get(source, from, to)?.calls
  );

export const saveSweepCursor = (
  db: DatabaseSync,
  sweep: string,
  claim: string,
  day: string,
  cursor: Cursor | null
) => {
  db.prepare(`UPDATE history_reconcile SET day = ?, before_ms = ?, before_id = ?
    WHERE source = ? AND claim = ?`).run(
    day,
    cursor?.ms ?? null,
    cursor?.id ?? null,
    sweep,
    claim
  );
};

export const saveSweepPage = (
  db: DatabaseSync,
  source: string,
  sweep: string,
  claim: string,
  day: string,
  cursor: Cursor | null,
  events: readonly HistoryEvent[]
) =>
  transaction(db, () => {
    const added = saveReconciledPage(db, source, events);
    if (added > 0) {
      db.prepare(`UPDATE progress SET started = (SELECT min(at) FROM events WHERE source = ?)
        WHERE source = ?`).run(source, source);
    }
    saveSweepCursor(db, sweep, claim, day, cursor);
    return added;
  });

export const completeSweep = (
  db: DatabaseSync,
  sweep: string,
  claim: string,
  now: number
) => {
  db.prepare(`UPDATE history_reconcile SET day = NULL, through = NULL, checked = ?
    WHERE source = ? AND claim = ?`).run(now, sweep, claim);
};

export const releaseSweep = (
  db: DatabaseSync,
  sweep: string,
  claim: string
) => {
  db.prepare(`UPDATE history_reconcile SET claim = NULL, claim_until = NULL
    WHERE source = ? AND claim = ?`).run(sweep, claim);
};
