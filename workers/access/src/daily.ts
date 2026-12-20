import { Effect, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";
import { CurrentInvocation, EvlogLogger, implement } from "iii-effect";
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
import type { EnrollmentWindow } from "./contracts.ts";

const hour = 3_600_000;

interface Count {
  team: string;
  enrolled: number;
}

export const summarize = (
  { from, to }: EnrollmentWindow,
  counts: readonly Count[]
) => {
  // Withhold one more team so subtracting the visible counts from the
  // total cannot isolate a single hidden row. Choose it independently of size.
  const small = counts.some(({ enrolled }) => enrolled < 3);
  const companion = small
    ? counts.find(({ enrolled }) => enrolled >= 3)
    : undefined;
  return {
    from,
    to,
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
// (team, at_ms) index finds the last observation before each closing instant.
const snapshots = (cutoffs: readonly number[], end: number) =>
  Effect.gen(function* readSnapshots() {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<Count & { cutoff: number }>`
      WITH teams AS MATERIALIZED (
        SELECT DISTINCT team FROM access_enrollment
        WHERE at_ms < ${end}::bigint
        LIMIT ${maxTeams + 1}
      )
      SELECT d.cutoff::float8 AS cutoff, t.team, c.enrolled
      FROM jsonb_array_elements_text(${JSON.stringify(cutoffs)}::jsonb) AS d(cutoff)
      CROSS JOIN teams t
      CROSS JOIN LATERAL (
        SELECT enrolled FROM access_enrollment
        WHERE team = t.team AND at_ms < d.cutoff::bigint
        ORDER BY at_ms DESC LIMIT 1
      ) c
      WHERE ${end}::bigint <= extract(epoch FROM statement_timestamp()) * 1000
      ORDER BY d.cutoff::bigint, t.team COLLATE "C"`;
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
    const days = [];
    const byCutoff = Map.groupBy(rows, (row) => row.cutoff);
    for (const window of windows) {
      const counts = byCutoff.get(window.to);
      if (!counts) {
        return yield* fail("incomplete_history");
      }
      if (counts.length > maxTeams) {
        return yield* fail("too_many_teams");
      }
      if (!counts.every(({ team }) => Schema.is(Team)(team))) {
        return yield* fail("unavailable");
      }
      days.push(summarize(window, counts));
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
      // A routing check only. Keep suppression here even for named callers.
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
