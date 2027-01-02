// Deliveries belong to devices. A pull checks a provider across all its accounts.
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { raise } from "iii-effect";

import { sourceChanged } from "./contracts.ts";
import { toInstant } from "./rows.ts";
import { unavailable } from "./write.ts";

interface Check {
  readonly checked_ms: number;
  readonly failed: number;
  readonly provider: string;
  readonly reason: string | null;
}

export const checks = Effect.gen(function* checksRun() {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<Check>`SELECT * FROM pull_checks ORDER BY provider`;
}).pipe(Effect.mapError(unavailable));

export const checked = (
  provider: string,
  wasFailed: boolean,
  failed: boolean,
  reason: string | null
) =>
  Effect.gen(function* checkedRun() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT OR REPLACE INTO pull_checks ${sql.insert({
      checked_ms: Date.now(),
      failed: Number(failed),
      provider,
      reason,
    })}`.pipe(Effect.mapError(unavailable));
    if (failed !== wasFailed) {
      yield* raise(sourceChanged, {
        event_id: randomUUID(),
        failed,
        provider,
      }).pipe(
        Effect.catch(({ code }) =>
          Effect.logWarning(
            `health::on-source-changed was not raised (${code})`
          )
        )
      );
    }
  });

interface Status {
  readonly checked_ms: number | null;
  readonly delivered_ms: number | null;
  readonly failed: number | null;
  readonly provider: string;
  readonly reason: string | null;
  readonly source: number | null;
}

export const freshness = (only?: readonly number[], provider?: string) =>
  Effect.gen(function* freshnessRun() {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<Status>`
      SELECT * FROM (
        SELECT s.id AS source, f.provider, d.delivered_ms, c.checked_ms, c.failed, c.reason
        FROM sources s JOIN feeds f ON f.id = s.feed
        LEFT JOIN deliveries d ON d.source = s.id
        LEFT JOIN pull_checks c ON c.provider = f.provider
        UNION ALL
        SELECT NULL, c.provider, NULL, c.checked_ms, c.failed, c.reason FROM pull_checks c
        WHERE NOT EXISTS (SELECT 1 FROM feeds f JOIN sources s ON s.feed = f.id WHERE f.provider = c.provider)
      ) WHERE ${provider === undefined ? sql`1 = 1` : sql`provider = ${provider}`}
        AND ${only !== undefined && only.length > 0 ? sql`source IN ${sql.in(only)}` : sql`1 = 1`}
      ORDER BY provider, source`.pipe(Effect.mapError(unavailable));
    return {
      incomplete: rows.some((row) => row.reason !== null),
      source_status: rows.map((row) => ({
        failed: row.failed === null ? null : row.failed === 1,
        last_checked_at:
          row.checked_ms === null ? null : toInstant(row.checked_ms),
        last_delivered_at:
          row.delivered_ms === null ? null : toInstant(row.delivered_ms),
        provider: row.provider,
        reason: row.reason,
        source: row.source,
      })),
    };
  });
