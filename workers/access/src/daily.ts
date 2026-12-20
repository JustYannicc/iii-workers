import { Effect, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";
import { EvlogLogger, implement } from "iii-effect";
import { check } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";

import { Team } from "./client.ts";
import {
  dailyEnrollment,
  DailyEnrollmentError,
  maxDays,
  maxTeams,
} from "./contracts.ts";

const dayMs = 86_400_000;
const calendarDate = /^\d{4}-\d{2}-\d{2}$/u;
const midnight = (value: string) => {
  if (!calendarDate.test(value)) {
    return Number.NaN;
  }
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(value)
    ? ms
    : Number.NaN;
};

interface Count {
  team: string;
  enrolled: number;
}

export const summarize = (day: string, counts: readonly Count[]) => {
  // Withhold one more team so subtracting the visible counts from the
  // total cannot isolate a single hidden row. Choose it independently of size.
  const small = counts.some(({ enrolled }) => enrolled < 3);
  const companion = small
    ? counts.find(({ enrolled }) => enrolled >= 3)
    : undefined;
  return {
    day,
    total: counts.reduce((sum, row) => sum + row.enrolled, 0),
    teams: counts.map((row) => ({
      team: row.team,
      enrolled:
        row.enrolled < 3 || row === companion
          ? ("unavailable" as const)
          : row.enrolled,
    })),
  };
};

const fail = (reason: DailyEnrollmentError["reason"]) =>
  Effect.fail(new DailyEnrollmentError({ reason }));

// One statement sees both sides of a transfer at the same snapshot. The
// (team, at_ms) index finds the last observation before each midnight.
const snapshots = (from: number, to: number) =>
  Effect.gen(function* readSnapshots() {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<Count & { cutoff: number }>`
      WITH teams AS MATERIALIZED (
        SELECT DISTINCT team FROM access_enrollment
        WHERE at_ms < ${to}::bigint
        LIMIT ${maxTeams + 1}
      )
      SELECT d.cutoff::float8 AS cutoff, t.team, c.enrolled
      FROM generate_series(${from + dayMs}::bigint, ${to}::bigint, ${dayMs}::bigint) AS d(cutoff)
      CROSS JOIN teams t
      CROSS JOIN LATERAL (
        SELECT enrolled FROM access_enrollment
        WHERE team = t.team AND at_ms < d.cutoff
        ORDER BY at_ms DESC LIMIT 1
      ) c
      WHERE ${to}::bigint <= extract(epoch FROM statement_timestamp()) * 1000
      ORDER BY d.cutoff, t.team COLLATE "C"`;
  });

export const dateRange = ({ from, to }: { from: string; to: string }) =>
  Effect.gen(function* parseDates() {
    const start = midnight(from);
    const end = midnight(to);
    if (!(start < end)) {
      return yield* fail("invalid_range");
    }
    if (end - start > maxDays * dayMs) {
      return yield* fail("range_too_long");
    }
    return { start, end };
  });

export const readDaily = (
  input: { from: string; to: string },
  token: Generation
) =>
  Effect.gen(function* collectDays() {
    const { start, end } = yield* dateRange(input);
    const rows = yield* snapshots(start, end).pipe(
      Effect.tap(() => check(token)),
      privateSql,
      Effect.mapError(() => new DailyEnrollmentError({ reason: "unavailable" }))
    );
    const days = [];
    const byCutoff = Map.groupBy(rows, (row) => row.cutoff);
    for (let cutoff = start + dayMs; cutoff <= end; cutoff += dayMs) {
      const counts = byCutoff.get(cutoff);
      if (!counts) {
        return yield* fail("incomplete_history");
      }
      if (counts.length > maxTeams) {
        return yield* fail("too_many_teams");
      }
      if (!counts.every(({ team }) => Schema.is(Team)(team))) {
        return yield* fail("unavailable");
      }
      days.push(
        summarize(new Date(cutoff - dayMs).toISOString().slice(0, 10), counts)
      );
    }
    return { days };
  });

export const offlineDaily = implement(dailyEnrollment, () =>
  fail("unavailable")
);

export const dailyHandler = (token: Generation) => {
  const gate = Semaphore.makeUnsafe(1);
  return implement(dailyEnrollment, (input) =>
    Effect.gen(function* serveDaily() {
      const log = yield* EvlogLogger;
      const result = yield* readDaily(input, token).pipe(
        gate.withPermits(1),
        Effect.timeoutOrElse({
          duration: "5 seconds",
          orElse: () => fail("unavailable"),
        })
      );
      log.set({ access: { days: result.days.length } });
      return result;
    })
  );
};
