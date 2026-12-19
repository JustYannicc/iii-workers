import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import type { decodeBatch } from "./catalog.ts";
import { createCollector } from "./collector.ts";
import type { Usage as Collector } from "./collector.ts";
import type { ToolReportData } from "./report.ts";

type Operation<A> = Effect.Effect<A, unknown, SqlClient.SqlClient>;

export interface Usage {
  readonly accept: (
    caller: string,
    body: Parameters<typeof decodeBatch>[0]
  ) => Operation<boolean>;
  readonly completed: (
    caller: string,
    wrapper: string,
    functionId: string,
    failed: boolean
  ) => Operation<void>;
  readonly flush: () => Operation<void>;
  readonly report: () => Operation<ToolReportData>;
}

export interface ToolReservation {
  readonly accept: Collector["accept"];
  readonly invalidate: () => void;
  readonly release: () => void;
}

export interface PreparedUsage extends Usage {
  readonly prepare: () => Effect.Effect<() => ToolReservation, unknown>;
}

// A reservation belongs to one verified upload. Legacy calls can only
// supply observations without directory evidence, even from JavaScript.
const forProducer = (collector: Collector): PreparedUsage => ({
  accept: (caller, body) => collector.accept(caller, body),
  completed: (caller, wrapper, id, failed) =>
    collector.completed(caller, wrapper, id, failed),
  flush: collector.flush,
  report: collector.report,
  prepare: () =>
    collector.prepare().pipe(
      Effect.map(() => {
        let held = false;
        return () => {
          if (held) {
            throw new Error("Upload already reserved");
          }
          held = true;
          const reservation = collector.hold();
          let open = true;
          return {
            accept: (caller, body, revision, history) =>
              Effect.suspend(() => {
                if (!open) {
                  return Effect.fail("Upload reservation closed");
                }
                open = false;
                return collector.accept(caller, body, revision, history);
              }),
            release() {
              open = false;
              reservation.release();
            },
            invalidate() {
              open = false;
              reservation.invalidate();
            },
          };
        };
      })
    ),
});

// Read wall time after the ownership check, not transaction start time.
const databaseTime = Effect.gen(function* readClock() {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql.onDialectOrElse({
    sqlite: () =>
      sql<{
        millis: number;
      }>`SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER) AS millis`,
    orElse: () => sql<{ millis: number }>`SELECT
      floor(extract(epoch FROM clock_timestamp()) * 1000)::float8 AS millis`,
  });
  if (
    !row ||
    !Number.isSafeInteger(row.millis) ||
    row.millis < 0 ||
    row.millis >= 253_401_696_000_000
  ) {
    return yield* Effect.fail("Invalid database time");
  }
  return row.millis;
});

export const createToolUsage = (
  check: Effect.Effect<void, unknown, SqlClient.SqlClient>,
  pool: string
) => createCollector(databaseTime, check, pool).pipe(Effect.map(forProducer));
