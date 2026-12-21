import { Effect } from "effect";
import type { Schema } from "effect";
import { SqlClient } from "effect/sql";

import { counts, digest } from "./keys.ts";
import type { Transaction } from "./keys.ts";

// The last committed administrator action is the reporting boundary.
// Use the audit's existing clock and bind it to the checksum so losing
// that row cannot expose earlier usage. Keep the original encoding until
// the first reset.
export const baseline = (sql: SqlClient.SqlClient) =>
  sql`(SELECT at_ms FROM access_audit WHERE action='enrollment.rebaseline'
    ORDER BY sequence DESC LIMIT 1)`;

// Same order and encoding as the restore check. The directory keeps the
// expected digest separately from the rows, including for an empty history.
export const enrollmentDigest = (sql: SqlClient.SqlClient) =>
  sql`(SELECT encode(sha256(convert_to(
    coalesce('from:' || ${baseline(sql)}::text || '|', '') || coalesce(string_agg(
    encode(convert_to(team,'UTF8'),'hex') || ':' || at_ms || ':' || enrolled,
    ',' ORDER BY team COLLATE "C", at_ms), ''), 'UTF8')), 'hex')
    FROM access_enrollment)`;

export const verifiedEnrollment = (sql: SqlClient.SqlClient) =>
  sql`(SELECT document::jsonb->>'enrollmentDigest' FROM access_directory WHERE singleton)
    = ${enrollmentDigest(sql)}`;

// Watch reads changes in the same snapshot as its captures. The view owner
// alone can read the directory and the audit boundary.
export const initializeEnrollmentView = Effect.gen(function* createView() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE OR REPLACE VIEW enrollment_status WITH (security_barrier=true) AS
    SELECT (${verifiedEnrollment(sql)}) IS TRUE AS verified, ${baseline(sql)} AS cutoff`;
  yield* sql`CREATE OR REPLACE VIEW verified_enrollment WITH (security_barrier=true) AS
    SELECT team, at_ms, enrolled FROM access_enrollment CROSS JOIN enrollment_status
    WHERE verified AND (cutoff IS NULL OR at_ms >= cutoff)`;
});

export const history = Effect.gen(function* readDigest() {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    value: string;
  }>`SELECT ${enrollmentDigest(sql)} AS value`;
  if (!row) {
    return yield* Effect.die(new Error("Missing enrollment digest"));
  }
  return row.value;
});

// Under the directory lock, before writing the document in the same
// transaction. A damaged history must never become trusted on the next
// change. Keep recording changes and let credential operations proceed.
export const recordCounts = (
  tx: Transaction,
  expected: Schema.Json | undefined
) =>
  Effect.gen(function* persistCounts() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`LOCK TABLE access_enrollment IN SHARE ROW EXCLUSIVE MODE`;
    const before = yield* history;
    const intact = before === (expected === undefined ? digest("") : expected);
    const last = yield* sql<{ team: string; enrolled: number }>`
    SELECT DISTINCT ON (team) team,enrolled FROM access_enrollment ORDER BY team,at_ms DESC`;
    const next = counts(tx.state, tx.policy);
    for (const row of last) {
      if (!next.has(row.team)) {
        next.set(row.team, 0);
      }
    }
    let changed = false;
    for (const [team, count] of next) {
      if (last.find((row) => row.team === team)?.enrolled !== count) {
        yield* sql`INSERT INTO access_enrollment VALUES (${team},${tx.now}::bigint,${count})
        ON CONFLICT (team,at_ms) DO UPDATE SET enrolled=excluded.enrolled`;
        changed = true;
      }
    }
    if (!intact) {
      // Preserve legacy backups without letting a damaged verified store
      // pass the restore check. Only an operator can restart tracking.
      return expected === undefined || expected === "unverified"
        ? "unverified"
        : null;
    }
    return changed ? yield* history : before;
  });
