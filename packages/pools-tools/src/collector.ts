import { Effect, Option, Schema, Semaphore } from "effect";
import { isString } from "effect/Predicate";
import { SqlClient } from "effect/sql";

import {
  catalog,
  dispatchers,
  graceMs,
  lookup,
  unnamed,
  weekMs,
  weekOf,
} from "./catalog.ts";
import type { Counter, decodeBatch } from "./catalog.ts";
import { claims, stageCounters } from "./claims.ts";
import type { Accept, Reservation } from "./claims.ts";
import { aggregate } from "./privacy.ts";
import {
  closedWeeks,
  reportClients,
  ToolWeekSchema,
  unavailableWeek,
} from "./report.ts";
import type { ToolReportData, ToolWeek } from "./report.ts";

type Operation<A> = Effect.Effect<A, unknown, SqlClient.SqlClient>;

export interface Usage {
  /** Commit calendar coverage before any grant or service admission. */
  readonly prepare: () => Effect.Effect<void, unknown>;
  /** Reserve before calling Access, including while its reply is in flight. */
  readonly hold: () => Reservation;
  readonly accept: Accept;
  readonly completed: (
    caller: string,
    wrapper: string,
    functionId: string,
    failed: boolean,
    directoryRevision?: number,
    directoryHistory?: string
  ) => Operation<void>;
  readonly flush: () => Operation<void>;
  readonly report: () => Operation<ToolReportData>;
}

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ version: Schema.Literal(2), report: ToolWeekSchema })
  ),
  {
    onExcessProperty: "error",
  }
);

const readRelease = (week: string, payload: string): ToolWeek => {
  const parsed = decode(payload);
  if (
    parsed._tag === "Some" &&
    parsed.value.report.week === week &&
    parsed.value.report.actions.every((row) =>
      lookup(row.connector, row.action)
    )
  ) {
    return parsed.value.report;
  }
  return unavailableWeek(week);
};

// One active gateway. A restart loses the open sample and all its threshold
// evidence together. SQL keeps closed reports and one calendar week per pool.
export const createCollector = (
  databaseTime: Operation<number>,
  check: Operation<void>,
  pool: string,
  enqueue?: (report: ToolWeek) => Operation<boolean>
): Operation<Usage> =>
  Effect.gen(function* create() {
    if (!pool.trim()) {
      return yield* Effect.fail("Missing pool");
    }
    const sql = yield* SqlClient.SqlClient;
    const lock = yield* Semaphore.make(1);
    const open = new Map<string, ReturnType<typeof aggregate>>();
    const fenced = <A>(work: Operation<A>) =>
      Effect.gen(function* ownTransaction() {
        // A savepoint can succeed and then lose the calendar on outer rollback.
        if (
          Option.isSome(yield* Effect.serviceOption(sql.transactionService))
        ) {
          return yield* Effect.fail(
            "Independent calendar transaction required"
          );
        }
        return yield* sql.withTransaction(
          check.pipe(
            Effect.andThen(work),
            Effect.tap(() => check)
          )
        );
      }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
    yield* fenced(sql`CREATE TABLE IF NOT EXISTS pool_tool_weeks (
      pool TEXT NOT NULL, week TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(pool, week))`);

    // Remember a week before accepting anything in it. A rollback can be
    // followed by a crash or replacement before the old writer can react.
    // The calendar marker includes a possible Monday crossing at admission.
    yield* fenced(sql`CREATE TABLE IF NOT EXISTS pool_tool_calendar (
      pool TEXT PRIMARY KEY, week TEXT NOT NULL)`);
    const remember = (week: string) =>
      Effect.gen(function* rememberWeek() {
        const [row] = yield* sql<{
          week: string;
        }>`INSERT INTO pool_tool_calendar (pool, week)
          VALUES (${pool}, ${week})
          ON CONFLICT (pool) DO UPDATE SET week = CASE
            WHEN pool_tool_calendar.week < excluded.week THEN excluded.week
            ELSE pool_tool_calendar.week END RETURNING week`;
        if (
          !row ||
          !isString(row.week) ||
          !/^\d{4}-\d{2}-\d{2}$/u.test(row.week) ||
          row.week < week
        ) {
          return yield* Effect.fail("Invalid calendar week");
        }
        return row.week;
      });

    // A format version cannot certify an imported release. Only trust exact
    // bytes inserted and committed by this instance. A conflict proves nothing.
    const committed = new Map<string, string>();
    const startup = yield* fenced(
      Effect.gen(function* startCalendar() {
        const now = yield* databaseTime;
        const existing =
          yield* sql`SELECT 1 FROM pool_tool_calendar WHERE pool=${pool}`;
        return {
          now,
          week: yield* remember(weekOf(now + weekMs)),
          replacement: existing.length > 0,
        };
      })
    );
    let latest = startup.now;
    let recorded = startup.week;
    // Never certify the startup week, a prior writer's week or their grace periods.
    // The first intake across Monday can fail before the marker commits.
    // If the clock then crosses back into Sunday before replacement, there is
    // no way to distinguish this from an ordinary restart. Skip the adjoining
    // week too. A later marker still takes precedence.
    const boundary = weekOf(startup.now + (startup.replacement ? weekMs : 0));
    let skipThrough =
      startup.replacement && recorded > boundary ? recorded : boundary;
    const timed = <A>(work: (now: number) => Operation<A>) =>
      Effect.gen(function* withCalendar() {
        const result = yield* fenced(
          Effect.gen(function* observe() {
            const now = yield* databaseTime;
            if (now < latest) {
              outstanding.clear();
              open.clear();
              committed.clear();
              const lastWeek =
                weekOf(latest) > recorded ? weekOf(latest) : recorded;
              if (lastWeek > skipThrough) {
                skipThrough = lastWeek;
              }
              return yield* Effect.fail("Database clock moved backwards");
            }
            // Observing time is irreversible, even if the final ownership
            // check or COMMIT fails. Only the durable marker waits for COMMIT.
            latest = now;
            // Cover the adjoining week on every observation, including idle flushes.
            const week = weekOf(now + weekMs);
            const oldest = weekOf(now - graceMs - 4 * weekMs);
            for (const key of open.keys()) {
              if (key < oldest) {
                open.delete(key);
              }
            }
            if (week > recorded && (yield* remember(week)) !== week) {
              return yield* Effect.fail("Calendar changed");
            }
            return { week, value: yield* work(now) };
          })
        );
        // A failed transaction must never advance our cache of durable weeks.
        if (result.week > recorded) {
          recorded = result.week;
        }
        return result.value;
      });

    // Access may consume a grant and lose the reply. The calendar must
    // cover the next Monday too: settlement can straddle the boundary.
    // The stored week is a replacement safety limit, never the clock used
    // to validate a batch or decide when to publish.
    const prepare = () => lock.withPermits(1)(timed(() => Effect.void));

    const add = (
      caller: string,
      rows: readonly Counter[],
      directory: string
    ) => {
      const oldest = weekOf(latest - graceMs - 4 * weekMs);
      for (const row of rows) {
        if (row.week > skipThrough && row.week >= oldest) {
          const entry = open.get(row.week) ?? aggregate(row.week);
          entry.add(caller, row, directory);
          open.set(row.week, entry);
        }
      }
    };

    const stage = (
      caller: string,
      body: (now: number) => Parameters<typeof decodeBatch>[0],
      revision?: number,
      history?: string
    ) =>
      Effect.gen(function* validateClaim() {
        const now = yield* timed((time) => Effect.succeed(time));
        return stageCounters(add, now, caller, body(now), revision, history);
      });

    const outstanding = claims(
      () => latest,
      (caller, body, revision, history) =>
        lock.withPermits(1)(stage(caller, () => body, revision, history))
    );
    const collect = (...args: Parameters<typeof stage>) =>
      stage(...args).pipe(
        Effect.map((commit) => {
          commit?.();
          return commit !== undefined;
        }),
        lock.withPermits(1)
      );

    const close = Effect.gen(function* closeWeeks() {
      const result = yield* timed((now) =>
        Effect.gen(function* save() {
          const firstOpen = weekOf(now - graceMs);
          const oldest = weekOf(now - graceMs - 4 * weekMs);
          // The observed clock never decreases. Insertion order puts the
          // earliest still-pending claim first, even after out-of-order
          // releases. Always retire weeks past the retention window.
          const first = outstanding.first();
          const closed = [...open.keys()].filter(
            (week) =>
              week < firstOpen &&
              (week < oldest || first === undefined || week < first)
          );
          const saved = new Map<string, string>();
          for (const week of closed) {
            const release = open.get(week)?.release();
            if (release && week >= oldest) {
              const payload = JSON.stringify({
                version: 2,
                report: release,
              });
              const rows = yield* sql<{
                week: string;
              }>`INSERT INTO pool_tool_weeks (pool, week, payload)
              VALUES (${pool}, ${week}, ${payload}) ON CONFLICT (pool, week) DO NOTHING RETURNING week`;
              if (rows.length === 1 && rows[0]?.week === week) {
                if (enqueue && !(yield* enqueue(release))) {
                  // The queue already owns this week. Undo only our fresh
                  // insert and retire the sample without trying it again.
                  yield* sql`DELETE FROM pool_tool_weeks
                    WHERE pool=${pool} AND week=${week}`;
                  continue;
                }
                saved.set(week, payload);
              }
            }
          }
          yield* sql`DELETE FROM pool_tool_weeks WHERE pool = ${pool} AND week < ${oldest} AND payload LIKE ${'{"version":2,%'}`;
          return {
            oldest,
            closed,
            inserted: saved,
            end: now - graceMs,
          };
        })
      );
      for (const [week, payload] of result.inserted) {
        committed.set(week, payload);
      }
      for (const week of committed.keys()) {
        if (week < result.oldest) {
          committed.delete(week);
        }
      }
      for (const week of result.closed) {
        open.delete(week);
      }
      return result.end;
    });

    const flush = () => lock.withPermits(1)(Effect.asVoid(close));
    const report = () =>
      lock.withPermits(1)(
        Effect.gen(function* load() {
          const end = yield* close;
          const rows = yield* fenced(sql<{ week: string; payload: string }>`
        SELECT week, payload FROM pool_tool_weeks
        WHERE pool = ${pool} AND week >= ${weekOf(end - 4 * weekMs)} AND week < ${weekOf(end)} ORDER BY week`);
          const weeks = closedWeeks(end + graceMs).map((week) => {
            const payload = rows.find((row) => row.week === week)?.payload;
            return readRelease(
              week,
              payload !== undefined && committed.get(week) === payload
                ? payload
                : "null"
            );
          });
          return {
            clients: reportClients,
            weeks,
          };
        })
      );

    return {
      prepare,
      hold: outstanding.hold,
      accept: (caller, body, revision, history) =>
        collect(caller, () => body, revision, history),
      flush,
      report,
      completed: (caller, wrapper, functionId, failed, revision, history) =>
        Effect.gen(function* service() {
          if (!dispatchers.has(wrapper) || !functionId.includes("::")) {
            return;
          }
          const label =
            catalog.find((item) => item.id !== "" && item.id === functionId) ??
            unnamed;
          yield* collect(
            caller,
            (now) => [
              {
                week: weekOf(now),
                connector: label.connector,
                action: label.action,
                count: 1,
                failures: failed ? 1 : 0,
              },
            ],
            revision,
            history
          );
        }).pipe(Effect.timeout("250 millis"), Effect.ignoreCause),
    };
  });
