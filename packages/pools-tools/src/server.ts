import { Clock, Effect, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import {
  catalog,
  dispatchers,
  graceMs,
  lookup,
  decodeBatch,
  valid,
  unnamed,
  weekMs,
  weekOf,
} from "./catalog.ts";
import type { Counter } from "./catalog.ts";
import { aggregate } from "./privacy.ts";
import { ToolWeekSchema } from "./report.ts";
import type { ToolReportData, ToolWeek } from "./report.ts";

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

const batch = (body: Parameters<typeof decodeBatch>[0], now: number) => {
  const decoded = decodeBatch(body);
  if (decoded._tag === "None" || decoded.value.length === 0) {
    return;
  }
  const rows: Counter[] = [];
  const seen = new Set<string>();
  for (const row of decoded.value) {
    if (!valid(row, now)) {
      return;
    }
    const key = `${row.week}/${row.connector}/${row.action}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    rows.push(row);
  }
  return rows;
};

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(ToolWeekSchema),
  {
    onExcessProperty: "error",
  }
);

const readRelease = (week: string, payload: string): ToolWeek => {
  const parsed = decode(payload);
  if (
    parsed._tag === "Some" &&
    parsed.value.week === week &&
    parsed.value.actions.every((row) => lookup(row.connector, row.action))
  ) {
    return parsed.value;
  }
  return { week, count: null, failures: null, recognized: null, actions: [] };
};

// One active gateway. A restart loses the open sample and all its threshold
// evidence together. Only immutable closed reports cross the SQL boundary.
export const createToolUsage = (
  check: Operation<void>,
  pool: string
): Operation<Usage> =>
  Effect.gen(function* create() {
    if (!pool.trim()) {
      return yield* Effect.fail("Missing pool");
    }
    const sql = yield* SqlClient.SqlClient;
    const lock = yield* Semaphore.make(1);
    const open = new Map<string, ReturnType<typeof aggregate>>();
    const fenced = <A>(work: Operation<A>) =>
      sql.withTransaction(
        check.pipe(
          Effect.andThen(work),
          Effect.tap(() => check)
        )
      );
    yield* fenced(sql`CREATE TABLE IF NOT EXISTS pool_tool_weeks (
      pool TEXT NOT NULL, week TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(pool, week))`);

    const collect = (caller: string, body: Parameters<typeof decodeBatch>[0]) =>
      lock.withPermits(1)(
        Effect.gen(function* accept() {
          const now = yield* Clock.currentTimeMillis;
          const rows = batch(body, now);
          if (!caller.trim() || !rows) {
            return false;
          }
          yield* fenced(Effect.void);
          for (const row of rows) {
            const current = open.get(row.week) ?? aggregate(row.week);
            open.set(row.week, current);
            current.add(caller, row);
          }
          return true;
        })
      );

    const flush = () =>
      lock.withPermits(1)(
        Effect.gen(function* close() {
          const now = yield* Clock.currentTimeMillis;
          const firstOpen = weekOf(now - graceMs);
          const oldest = weekOf(now - graceMs - 4 * weekMs);
          const closed = [...open.keys()].filter((week) => week < firstOpen);
          yield* fenced(
            Effect.gen(function* save() {
              for (const week of closed) {
                const release = open.get(week)?.release();
                if (release && week >= oldest) {
                  yield* sql`INSERT INTO pool_tool_weeks (pool, week, payload)
              VALUES (${pool}, ${week}, ${JSON.stringify(release)}) ON CONFLICT (pool, week) DO NOTHING`;
                }
              }
              yield* sql`DELETE FROM pool_tool_weeks WHERE pool = ${pool} AND week < ${oldest}`;
            })
          );
          for (const week of closed) {
            open.delete(week);
          }
        })
      );

    const report = () =>
      Effect.gen(function* load() {
        yield* flush();
        const now = yield* Clock.currentTimeMillis;
        const end = now - graceMs;
        const rows = yield* fenced(sql<{ week: string; payload: string }>`
        SELECT week, payload FROM pool_tool_weeks
        WHERE pool = ${pool} AND week >= ${weekOf(end - 4 * weekMs)} AND week < ${weekOf(end)} ORDER BY week`);
        const weeks = [4, 3, 2, 1].map((offset) => {
          const week = weekOf(end - offset * weekMs);
          return readRelease(
            week,
            rows.find((row) => row.week === week)?.payload ?? "null"
          );
        });
        return {
          clients: [
            "Codex (successes only)",
            "Claude Code (successes and reported failures)",
          ],
          weeks,
        };
      });

    return {
      accept: collect,
      flush,
      report,
      completed: (caller, wrapper, functionId, failed) =>
        Effect.gen(function* service() {
          if (!dispatchers.has(wrapper) || !functionId.includes("::")) {
            return;
          }
          const label =
            catalog.find((item) => item.id !== "" && item.id === functionId) ??
            unnamed;
          const week = weekOf(yield* Clock.currentTimeMillis);
          yield* collect(caller, [
            {
              week,
              connector: label.connector,
              action: label.action,
              count: 1,
              failures: failed ? 1 : 0,
            },
          ]);
        }).pipe(Effect.timeout("250 millis"), Effect.ignoreCause),
    };
  });
