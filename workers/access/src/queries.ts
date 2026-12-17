import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { privateSql } from "iii-effect-adapters/private-sql";

import { DeniedError } from "./error.ts";

interface Change {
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
      SELECT team, at_ms, enrolled,
        lead(at_ms) OVER (PARTITION BY team ORDER BY at_ms) AS next_ms
      FROM access_enrollment
    )
    SELECT team, at_ms::float8 AS at, enrolled FROM history
    WHERE (next_ms IS NULL OR next_ms > ${from}::bigint) AND at_ms < ${to}::bigint
    ORDER BY at_ms DESC, team`;
    const start = yield* sql<{
      since: number | null;
    }>`SELECT min(at_ms)::float8 AS since FROM access_enrollment`;
    const since = start[0]?.since;
    if (since === null || since === undefined) {
      return yield* Effect.fail(new DeniedError(503, "missing_history"));
    }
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
