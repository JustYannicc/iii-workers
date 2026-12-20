import { Effect, Semaphore } from "effect";
import { SqlClient } from "effect/sql";
import { CurrentInvocation, EvlogLogger, implement } from "iii-effect";
import { check } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";

import { dailyEnrollment, DailyEnrollmentError, maxDays } from "./contracts.ts";
import type { EnrollmentWindow } from "./contracts.ts";

const hour = 3_600_000;

const maxTeams = 128;

interface Snapshot {
  cutoff: number;
  total: number;
  overflow: boolean;
}

const fail = (reason: DailyEnrollmentError["reason"]) =>
  Effect.fail(new DailyEnrollmentError({ reason }));

// One statement sees both sides of a transfer at the same snapshot. The
// (team, at_ms) index finds the last observation before each closing instant.
const snapshots = (cutoffs: readonly number[], end: number) =>
  Effect.gen(function* readSnapshots() {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<Snapshot>`
      WITH teams AS MATERIALIZED (
        SELECT DISTINCT team FROM access_enrollment
        WHERE at_ms < ${end}::bigint
        LIMIT ${maxTeams + 1}
      )
      SELECT d.cutoff::float8 AS cutoff, sum(c.enrolled)::float8 AS total,
             count(*) > ${maxTeams} AS overflow
      FROM jsonb_array_elements_text(${JSON.stringify(cutoffs)}::jsonb) AS d(cutoff)
      CROSS JOIN teams t
      CROSS JOIN LATERAL (
        SELECT enrolled FROM access_enrollment
        WHERE team = t.team AND at_ms < d.cutoff::bigint
        ORDER BY at_ms DESC LIMIT 1
      ) c
      WHERE ${end}::bigint <= extract(epoch FROM statement_timestamp()) * 1000
      GROUP BY d.cutoff`;
  });

export const validateWindows = (windows: readonly EnrollmentWindow[]) =>
  Effect.gen(function* validate() {
    if (windows.length > maxDays) {
      return yield* fail("range_too_long");
    }
    let end: number | undefined;
    for (const { from, to } of windows) {
      if (
        !Number.isSafeInteger(from) ||
        !Number.isSafeInteger(to) ||
        to - from < 23 * hour ||
        to - from > 25 * hour ||
        (end !== undefined && from < end)
      ) {
        return yield* fail("invalid_range");
      }
      end = to;
    }
    if (end === undefined) {
      return yield* fail("invalid_range");
    }
    return end;
  });

export const readDaily = (
  { windows }: { windows: readonly EnrollmentWindow[] },
  token: Generation
) =>
  Effect.gen(function* collectDays() {
    const end = yield* validateWindows(windows);
    const rows = yield* snapshots(
      windows.map(({ to }) => to),
      end
    ).pipe(
      Effect.tap(() => check(token)),
      privateSql,
      Effect.mapError(() => new DailyEnrollmentError({ reason: "unavailable" }))
    );
    if (rows.some((row) => row.overflow)) {
      return yield* fail("too_many_teams");
    }
    const totals = new Map(rows.map(({ cutoff, total }) => [cutoff, total]));
    const days = [];
    for (const { from, to } of windows) {
      const total = totals.get(to);
      if (total === undefined) {
        return yield* fail("incomplete_history");
      }
      days.push({ from, to, total });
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
      // Connection names restrict routing but do not authenticate the caller.
      if ((yield* CurrentInvocation)?.caller?.worker !== "ledger") {
        return yield* fail("unavailable");
      }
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
