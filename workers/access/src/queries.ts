import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { privateSql } from "iii-effect-adapters/private-sql";

import { DeniedError } from "./error.ts";

interface Change {
  since: number;
  team: string;
  at: number;
  enrolled: number;
}

// The reporting role only needs SELECT on this table. Intervals are half-open.
export const enrollment = ({ from, to }: { from: number; to: number }) =>
  Effect.gen(function* readCounts() {
    if (
      !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(to) ||
      from >= to
    ) {
      return yield* Effect.fail(new DeniedError(400, "invalid_range"));
    }
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<Change>`
    WITH history AS (
      SELECT team, at_ms, enrolled, min(at_ms) OVER () AS since,
        lead(at_ms) OVER (PARTITION BY team ORDER BY at_ms) AS next_ms
      FROM access_enrollment
    )
    SELECT team, at_ms::float8 AS at, enrolled, since::float8 AS since FROM history
    WHERE (next_ms IS NULL OR next_ms > ${from}::bigint) AND at_ms < ${to}::bigint
    ORDER BY at_ms DESC, team`;
    // No verified observation before this cutoff is a successful empty read.
    const since = rows[0]?.since ?? null;
    const ends = new Map<string, number>();
    const intervals = rows.map(({ team, at, enrolled }) => {
      const end = ends.get(team) ?? to;
      ends.set(team, at);
      return { team, from: Math.max(at, from), to: end, enrolled };
    });
    return { since, intervals: intervals.toReversed() };
  }).pipe(
    privateSql,
    Effect.mapError((failure) =>
      failure instanceof DeniedError
        ? failure
        : new DeniedError(503, "unavailable")
    )
  );

// The reader holds the same repeatable-read snapshot for both views.
// A missing status row or a failed query cannot mean an empty directory.
export const planningEnrollment = (range: { from: number; to: number }) =>
  Effect.gen(function* verifiedChanges() {
    const sql = yield* SqlClient.SqlClient;
    const [status] = yield* sql<{ verified: boolean; cutoff: number | null }>`
      SELECT verified, cutoff::float8 AS cutoff FROM access_enrollment_status`;
    if (!status) {
      return yield* Effect.fail(new DeniedError(503, "unavailable"));
    }
    if (!status.verified) {
      return { enrollment: "unverified" } as const;
    }
    const { since, intervals } = yield* enrollment(range);
    if (since === null) {
      return { enrollment: "unobserved" } as const;
    }
    if (!intervals.some((row) => row.to === range.to && row.enrolled > 0)) {
      return { enrollment: "empty" } as const;
    }
    return { since, intervals, cutoff: status.cutoff };
  }).pipe(privateSql);
