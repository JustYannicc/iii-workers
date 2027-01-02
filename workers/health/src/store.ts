// The store: one SQLite database in iii's `database` worker, reached through Effect's SqlClient.
// Every row carries `seq`, a number from one counter that grows with every change, so "what
// changed since" is `seq > cursor`; a deletion keeps the row as a tombstone with a new seq. An
// upsert that changes nothing keeps its seq, so handing the same records in again is no change.
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import type { SqlError, Statement } from "effect/sql";

import type { Window } from "./contracts.ts";
import type { OriginKey, Rows } from "./rows.ts";

/** The database worker's connection the layer keeps its data in. */
export const DATABASE = "health";

/** Rows per INSERT: SQLite takes 32766 parameters, a sample row binds 14. */
const CHUNK = 400;

const TABLES = ["samples", "dailies", "sleeps", "workouts"] as const;
type Table = (typeof TABLES)[number];

const TYPE_OF: Record<Table, "sample" | "daily" | "sleep" | "workout"> = {
  dailies: "daily",
  samples: "sample",
  sleeps: "sleep",
  workouts: "workout",
};
const TABLE_OF = {
  daily: "dailies",
  sample: "samples",
  sleep: "sleeps",
  workout: "workouts",
} as const satisfies Record<string, Table>;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS counter (id INTEGER PRIMARY KEY CHECK (id = 1), seq INTEGER NOT NULL)`,
  `INSERT OR IGNORE INTO counter (id, seq) VALUES (1, 0)`,
  `CREATE TABLE IF NOT EXISTS feeds (id INTEGER PRIMARY KEY, provider TEXT NOT NULL, account TEXT NOT NULL, UNIQUE (provider, account))`,
  `CREATE TABLE IF NOT EXISTS sources (id INTEGER PRIMARY KEY, feed INTEGER NOT NULL, device TEXT NOT NULL, app TEXT NOT NULL, UNIQUE (feed, device, app))`,
  `CREATE TABLE IF NOT EXISTS cursors (provider TEXT NOT NULL, account TEXT NOT NULL, cursor TEXT NOT NULL, synced_ms INTEGER NOT NULL, PRIMARY KEY (provider, account))`,
  `CREATE TABLE IF NOT EXISTS deliveries (source INTEGER PRIMARY KEY, delivered_ms INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS pull_checks (provider TEXT PRIMARY KEY, checked_ms INTEGER NOT NULL, failed INTEGER NOT NULL, reason TEXT)`,
  `INSERT OR IGNORE INTO pull_checks SELECT provider, synced_ms, 0, NULL FROM cursors WHERE account = ''`,
  `CREATE TABLE IF NOT EXISTS samples (feed INTEGER NOT NULL, key TEXT NOT NULL, source INTEGER NOT NULL, kind TEXT NOT NULL, start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL, offset_min INTEGER NOT NULL, date TEXT NOT NULL, value REAL NOT NULL, details TEXT, deleted INTEGER NOT NULL DEFAULT 0, seq INTEGER NOT NULL, batch INTEGER NOT NULL, PRIMARY KEY (feed, key))`,
  `CREATE INDEX IF NOT EXISTS samples_by_day ON samples (kind, date)`,
  `CREATE INDEX IF NOT EXISTS samples_by_time ON samples (kind, start_ms)`,
  `CREATE INDEX IF NOT EXISTS samples_by_seq ON samples (seq)`,
  `CREATE TABLE IF NOT EXISTS dailies (feed INTEGER NOT NULL, key TEXT NOT NULL, source INTEGER NOT NULL, kind TEXT NOT NULL, date TEXT NOT NULL, value REAL NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, seq INTEGER NOT NULL, batch INTEGER NOT NULL, PRIMARY KEY (feed, key))`,
  `CREATE INDEX IF NOT EXISTS dailies_by_day ON dailies (kind, date)`,
  `CREATE INDEX IF NOT EXISTS dailies_by_seq ON dailies (seq)`,
  `CREATE TABLE IF NOT EXISTS sleeps (feed INTEGER NOT NULL, key TEXT NOT NULL, source INTEGER NOT NULL, start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL, offset_min INTEGER NOT NULL, date TEXT NOT NULL, score REAL, stage_seconds TEXT NOT NULL, stages TEXT NOT NULL, details TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, seq INTEGER NOT NULL, batch INTEGER NOT NULL, PRIMARY KEY (feed, key))`,
  `CREATE INDEX IF NOT EXISTS sleeps_by_day ON sleeps (date)`,
  `CREATE INDEX IF NOT EXISTS sleeps_by_seq ON sleeps (seq)`,
  `CREATE TABLE IF NOT EXISTS workouts (feed INTEGER NOT NULL, key TEXT NOT NULL, source INTEGER NOT NULL, activity TEXT NOT NULL, start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL, offset_min INTEGER NOT NULL, date TEXT NOT NULL, distance REAL, energy REAL, steps REAL, hr_avg REAL, hr_max REAL, details TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, seq INTEGER NOT NULL, batch INTEGER NOT NULL, PRIMARY KEY (feed, key))`,
  `CREATE INDEX IF NOT EXISTS workouts_by_day ON workouts (date)`,
  `CREATE INDEX IF NOT EXISTS workouts_by_seq ON workouts (seq)`,
  // What was forgotten at once: which source, and the days it had. No value, time or device.
  `CREATE TABLE IF NOT EXISTS forgotten (seq INTEGER PRIMARY KEY, source INTEGER NOT NULL, first TEXT NOT NULL, last TEXT NOT NULL)`,
];

/**
 * SQLite leaves a deleted row's bytes in the file's free pages until they are reused. With
 * secure_delete on, it overwrites them as it frees them, so a deleted value or device name is gone
 * from the file too. It is a setting of the connection, so every transaction that deletes or
 * blanks rows turns it on for the connection it holds.
 */
const overwriteDeleted = Effect.gen(function* overwriteDeletedRun() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.unsafe("PRAGMA secure_delete = ON");
});

/**
 * A database in write-ahead-log mode keeps earlier versions of pages in its log until a
 * checkpoint: after forgetting, write them back and empty the log, so no copy of a forgotten row
 * stays there. A database in another mode answers it as a no-op.
 */
const emptyLog = Effect.gen(function* emptyLogRun() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.unsafe("PRAGMA wal_checkpoint(TRUNCATE)");
});

/** Creates what is missing. Run once when the worker starts; safe to run again. */
export const migrate = Effect.gen(function* migrateRun() {
  const sql = yield* SqlClient.SqlClient;
  for (const statement of SCHEMA) {
    yield* sql.unsafe(statement);
  }
});

const chunks = <A>(
  list: readonly A[],
  size = CHUNK
): (readonly [A, ...A[]])[] => {
  const out: (readonly [A, ...A[]])[] = [];
  for (let index = 0; index < list.length; index += size) {
    const [head, ...rest] = list.slice(index, index + size);
    if (head !== undefined) {
      out.push([head, ...rest]);
    }
  }
  return out;
};

const one = <A>(rows: readonly A[]): A | undefined => rows[0];

/** Maps a list that has at least one item to one that still says so, as sql.insert wants. */
const nonEmptyMap = <A, B>(
  [head, ...rest]: readonly [A, ...A[]],
  map: (item: A) => B
): readonly [B, ...B[]] => [map(head), ...rest.map(map)];

const feedId = (provider: string, account: string) =>
  Effect.gen(function* feedIdRun() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT OR IGNORE INTO feeds ${sql.insert({ account, provider })}`;
    const row = one(
      yield* sql<{
        id: number;
      }>`SELECT id FROM feeds WHERE provider = ${provider} AND account = ${account}`
    );
    return row?.id ?? 0;
  });

const sourceIds = (feed: number, origins: readonly OriginKey[], now: number) =>
  Effect.gen(function* sourceIdsRun() {
    const sql = yield* SqlClient.SqlClient;
    const unique = [
      ...new Map(
        origins.map((origin) => [`${origin.device}\u0000${origin.app}`, origin])
      ).values(),
    ];
    for (const part of chunks(unique)) {
      yield* sql`INSERT OR IGNORE INTO sources ${sql.insert(nonEmptyMap(part, (origin) => ({ app: origin.app, device: origin.device, feed })))}`;
    }
    const rows = yield* sql<{
      app: string;
      device: string;
      id: number;
    }>`SELECT id, device, app FROM sources WHERE feed = ${feed}`;
    const ids = new Map(
      rows.map((row) => [`${row.device}\u0000${row.app}`, row.id])
    );
    const source = (origin: OriginKey) =>
      ids.get(`${origin.device}\u0000${origin.app}`) ?? 0;
    for (const part of chunks(unique)) {
      yield* sql`INSERT OR REPLACE INTO deliveries ${sql.insert(nonEmptyMap(part, (origin) => ({ delivered_ms: now, source: source(origin) })))}`;
    }
    return source;
  });

const readCounter = Effect.gen(function* readCounterRun() {
  const sql = yield* SqlClient.SqlClient;
  const row = one(
    yield* sql<{ seq: number }>`SELECT seq FROM counter WHERE id = 1`
  );
  return row?.seq ?? 0;
});

// What changes when a kept row is written again; anything else is no change.
const CHANGED: Record<Table, readonly string[]> = {
  dailies: ["source", "kind", "date", "value"],
  samples: [
    "source",
    "kind",
    "start_ms",
    "end_ms",
    "offset_min",
    "date",
    "value",
    "details",
  ],
  sleeps: [
    "source",
    "start_ms",
    "end_ms",
    "offset_min",
    "date",
    "score",
    "stage_seconds",
    "stages",
    "details",
  ],
  workouts: [
    "source",
    "activity",
    "start_ms",
    "end_ms",
    "offset_min",
    "date",
    "distance",
    "energy",
    "steps",
    "hr_avg",
    "hr_max",
    "details",
  ],
};

const upsertClause = (table: Table) => {
  const columns = CHANGED[table];
  const differs = [
    `${table}.deleted = 1`,
    ...columns.map((column) => `${table}.${column} IS NOT excluded.${column}`),
  ].join(" OR ");
  const set = columns.map((column) => `${column} = excluded.${column}`);
  return `ON CONFLICT (feed, key) DO UPDATE SET ${[
    ...set,
    `seq = CASE WHEN ${differs} THEN excluded.seq ELSE ${table}.seq END`,
    "deleted = 0",
    "batch = excluded.batch",
  ].join(", ")}`;
};

/** An answer being put together: its fields writable, so an optional one is set only when present. */
type Building<T> = { -readonly [K in keyof T]: T[K] };

/** What a column of a row the store writes holds. */
type Cell = string | number | null;

const upsert = (table: Table, rows: readonly Record<string, Cell>[]) =>
  Effect.gen(function* upsertRun() {
    const sql = yield* SqlClient.SqlClient;
    for (const part of chunks(rows)) {
      yield* sql`INSERT INTO ${sql(table)} ${sql.insert(part)} ${sql.literal(upsertClause(table))}`;
    }
  });

/**
 * Tombstones the live rows a condition names, each with its own seq above `base`: seq is base plus
 * the row's place among the rowids, so one statement does any number. Answers the new counter.
 */
/**
 * What a deleted row keeps: its key, day, kind and source, so a consumer learns which day to read
 * again. Its value, times, stages and the source's own numbers are blanked.
 */
const SCRUB: Record<Table, string> = {
  dailies: "value = 0",
  samples:
    "value = 0, details = NULL, start_ms = 0, end_ms = 0, offset_min = 0",
  sleeps:
    "score = NULL, stage_seconds = '{}', stages = '[]', details = '{}', start_ms = 0, end_ms = 0, offset_min = 0",
  workouts:
    "activity = '', distance = NULL, energy = NULL, steps = NULL, hr_avg = NULL, hr_max = NULL, details = '{}', start_ms = 0, end_ms = 0, offset_min = 0",
};

const tombstone = (table: Table, where: Statement.Fragment, base: number) =>
  Effect.gen(function* tombstoneRun() {
    const sql = yield* SqlClient.SqlClient;
    const bounds = one(
      yield* sql<{
        high: number | null;
        low: number | null;
      }>`SELECT MIN(rowid) AS low, MAX(rowid) AS high FROM ${sql(table)} WHERE deleted = 0 AND ${where}`
    );
    if (
      bounds?.low === null ||
      bounds?.low === undefined ||
      bounds.high === null
    ) {
      return base;
    }
    yield* sql`UPDATE ${sql(table)} SET deleted = 1, ${sql.literal(SCRUB[table])}, seq = ${base + 1 - bounds.low} + rowid WHERE deleted = 0 AND ${where}`;
    return base + 1 + bounds.high - bounds.low;
  });

export interface Written {
  readonly after: number;
  readonly changed: number;
  readonly cursor: number;
  readonly first?: string;
  readonly kinds: readonly string[];
  readonly last?: string;
}

const summarize = (after: number, cursor: number) =>
  Effect.gen(function* summarizeRun() {
    const sql = yield* SqlClient.SqlClient;
    const kinds = new Set<string>();
    let changed = 0;
    let first: string | undefined;
    let last: string | undefined;
    for (const table of TABLES) {
      const label =
        table === "samples" || table === "dailies"
          ? "kind"
          : `'${TYPE_OF[table]}'`;
      const rows = yield* sql<{
        first: string;
        kind: string;
        last: string;
        n: number;
      }>`SELECT ${sql.literal(label)} AS kind, MIN(date) AS first, MAX(date) AS last, COUNT(*) AS n FROM ${sql(table)} WHERE seq > ${after} GROUP BY 1`;
      for (const row of rows) {
        kinds.add(row.kind);
        changed += row.n;
        first = first === undefined || row.first < first ? row.first : first;
        last = last === undefined || row.last > last ? row.last : last;
      }
    }
    const written: Building<Written> = {
      after,
      changed,
      cursor,
      kinds: [...kinds].toSorted(),
    };
    if (first !== undefined) {
      written.first = first;
    }
    if (last !== undefined) {
      written.last = last;
    }
    return written;
  });

export interface Batch {
  readonly account: string;
  readonly complete?: readonly Window[] | undefined;
  /** For a pull: where the source stopped, kept in the same transaction as its records. */
  readonly cursor?:
    | { readonly account: string; readonly value: string }
    | undefined;
  readonly provider: string;
  readonly rows: Rows;
}

/** Writes one batch in one transaction: its records, its deletions, its complete days, its cursor. */
export const write = (batch: Batch, now: number) =>
  Effect.gen(function* writeRun() {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql.withTransaction(
      Effect.gen(function* inTransactionRun() {
        yield* overwriteDeleted;
        const { rows } = batch;
        const feed = yield* feedId(batch.provider, batch.account);
        const source = yield* sourceIds(
          feed,
          [
            ...rows.samples.map((row) => row.origin),
            ...rows.dailies.map((row) => row.origin),
            ...rows.sleeps.map((row) => row.origin),
            ...rows.workouts.map((row) => row.origin),
          ],
          now
        );
        const after = yield* readCounter;
        const batchId = after + 1;
        let next = after;
        const stamp = () => {
          next += 1;
          return next;
        };
        yield* upsert(
          "samples",
          rows.samples.map(({ origin, ...row }) => ({
            ...row,
            batch: batchId,
            feed,
            seq: stamp(),
            source: source(origin),
          }))
        );
        yield* upsert(
          "dailies",
          rows.dailies.map(({ origin, ...row }) => ({
            ...row,
            batch: batchId,
            feed,
            seq: stamp(),
            source: source(origin),
          }))
        );
        yield* upsert(
          "sleeps",
          rows.sleeps.map(({ origin, ...row }) => ({
            ...row,
            batch: batchId,
            feed,
            seq: stamp(),
            source: source(origin),
          }))
        );
        yield* upsert(
          "workouts",
          rows.workouts.map(({ origin, ...row }) => ({
            ...row,
            batch: batchId,
            feed,
            seq: stamp(),
            source: source(origin),
          }))
        );
        for (const type of ["sample", "daily", "sleep", "workout"] as const) {
          const keys = rows.deletions
            .filter((deletion) => deletion.of === type)
            .map((deletion) => deletion.key);
          for (const part of chunks(keys)) {
            next = yield* tombstone(
              TABLE_OF[type],
              sql.and([sql`feed = ${feed}`, sql`key IN ${sql.in(part)}`]),
              next
            );
          }
        }
        for (const window of batch.complete ?? []) {
          const table = TABLE_OF[window.of];
          // What the source still has but sent in a form not taken stays as it was.
          const kept = rows.refusedKeys
            .filter((refused) => refused.of === window.of)
            .map((refused) => refused.key);
          next = yield* tombstone(
            table,
            sql.and([
              sql`feed = ${feed}`,
              sql`batch <> ${batchId}`,
              sql`date >= ${window.from}`,
              sql`date <= ${window.to}`,
              ...(kept.length === 0 ? [] : [sql`key NOT IN ${sql.in(kept)}`]),
              ...(window.kind !== undefined &&
              (table === "samples" || table === "dailies")
                ? [sql`kind = ${window.kind}`]
                : []),
            ]),
            next
          );
        }
        yield* sql`UPDATE counter SET seq = ${next} WHERE id = 1`;
        if (batch.cursor !== undefined) {
          yield* sql`INSERT INTO cursors ${sql.insert({
            account: batch.cursor.account,
            cursor: batch.cursor.value,
            provider: batch.provider,
            synced_ms: now,
          })} ON CONFLICT (provider, account) DO UPDATE SET cursor = excluded.cursor, synced_ms = excluded.synced_ms`;
        }
        return yield* summarize(after, next);
      })
    );
  });

/** What one source has kept, over every table: its kinds, how many records, its first and last day. */
const keptOf = (source: number) =>
  Effect.gen(function* keptOfRun() {
    const sql = yield* SqlClient.SqlClient;
    const kinds: string[] = [];
    let count = 0;
    let from: string | undefined;
    let to: string | undefined;
    for (const table of TABLES) {
      const label =
        table === "samples" || table === "dailies"
          ? "kind"
          : `'${TYPE_OF[table]}'`;
      const rows = yield* sql<{
        first: string;
        kind: string;
        last: string;
        n: number;
      }>`SELECT ${sql.literal(label)} AS kind, MIN(date) AS first, MAX(date) AS last, COUNT(*) AS n FROM ${sql(table)} WHERE source = ${source} GROUP BY 1`;
      for (const row of rows) {
        kinds.push(row.kind);
        count += row.n;
        from = from === undefined || row.first < from ? row.first : from;
        to = to === undefined || row.last > to ? row.last : to;
      }
    }
    return { count, from, kinds, to };
  });

/**
 * Deletes everything a provider (one account of it, or with no provider every one) handed in: the
 * rows, values and all, the sources with their device names, the feeds and where they were pulled
 * to. What stays is one line per source in `forgotten` (its id and first and last day), so a
 * consumer reading changes learns which days to read again.
 */
export const forget = (
  provider: string | undefined,
  account: string | undefined
) =>
  Effect.gen(function* forgetRun() {
    const sql = yield* SqlClient.SqlClient;
    const written = yield* sql.withTransaction(
      Effect.gen(function* inTransactionRun() {
        yield* overwriteDeleted;
        const which = sql.and([
          provider === undefined ? sql`1 = 1` : sql`provider = ${provider}`,
          account === undefined ? sql`1 = 1` : sql`account = ${account}`,
        ]);
        const feeds = (yield* sql<{
          id: number;
        }>`SELECT id FROM feeds WHERE ${which}`).map((row) => row.id);
        const after = yield* readCounter;
        let next = after;
        const kinds = new Set<string>();
        let deleted = 0;
        let first: string | undefined;
        let last: string | undefined;
        const ids =
          feeds.length === 0
            ? []
            : (yield* sql<{
                id: number;
              }>`SELECT id FROM sources WHERE feed IN ${sql.in(feeds)}`).map(
                (row) => row.id
              );
        for (const source of ids) {
          const kept = yield* keptOf(source);
          for (const kind of kept.kinds) {
            kinds.add(kind);
          }
          deleted += kept.count;
          if (kept.from !== undefined && kept.to !== undefined) {
            next += 1;
            yield* sql`INSERT INTO forgotten ${sql.insert({ first: kept.from, last: kept.to, seq: next, source })}`;
            first =
              first === undefined || kept.from < first ? kept.from : first;
            last = last === undefined || kept.to > last ? kept.to : last;
          }
        }
        if (feeds.length > 0) {
          for (const table of TABLES) {
            yield* sql`DELETE FROM ${sql(table)} WHERE feed IN ${sql.in(feeds)}`;
          }
          yield* sql`DELETE FROM deliveries WHERE source IN (SELECT id FROM sources WHERE feed IN ${sql.in(feeds)})`;
          yield* sql`DELETE FROM sources WHERE feed IN ${sql.in(feeds)}`;
          yield* sql`DELETE FROM feeds WHERE id IN ${sql.in(feeds)}`;
        }
        yield* sql`DELETE FROM cursors WHERE ${which}`;
        if (account === undefined) {
          yield* sql`DELETE FROM pull_checks WHERE ${which}`;
        }
        yield* sql`UPDATE counter SET seq = ${next} WHERE id = 1`;
        const forgotten: Building<Written & { sources: number }> = {
          after,
          changed: deleted,
          cursor: next,
          kinds: [...kinds].toSorted(),
          sources: ids.length,
        };
        if (first !== undefined) {
          forgotten.first = first;
        }
        if (last !== undefined) {
          forgotten.last = last;
        }
        return forgotten;
      })
    );
    yield* emptyLog;
    return written;
  });

export interface CursorRow {
  readonly cursor: string;
  readonly synced_ms: number;
}

export const cursorOf = (provider: string, account: string) =>
  Effect.gen(function* cursorOfRun() {
    const sql = yield* SqlClient.SqlClient;
    return one(
      yield* sql<CursorRow>`SELECT cursor, synced_ms FROM cursors WHERE provider = ${provider} AND account = ${account}`
    );
  });

export const counter = readCounter;

export interface SourceRow {
  readonly account: string;
  readonly app: string;
  readonly device: string;
  readonly id: number;
  readonly provider: string;
}

export const sources = (provider?: string) =>
  Effect.gen(function* sourcesRun() {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<SourceRow>`SELECT sources.id AS id, feeds.provider AS provider, feeds.account AS account, sources.device AS device, sources.app AS app FROM sources JOIN feeds ON feeds.id = sources.feed ${
      provider === undefined ? sql`` : sql`WHERE feeds.provider = ${provider}`
    } ORDER BY sources.id`;
  });

const sourceFilter = (only: readonly number[] | undefined) =>
  Effect.gen(function* sourceFilterRun() {
    const sql = yield* SqlClient.SqlClient;
    return only === undefined || only.length === 0
      ? sql`1 = 1`
      : sql`source IN ${sql.in(only)}`;
  });

export interface SamplePage {
  readonly after?: { start_ms: number; feed: number; key: string };
  readonly from: string;
  readonly kind: string;
  readonly limit: number;
  readonly only?: readonly number[] | undefined;
  readonly to: string;
}

export interface SampleOut {
  readonly date: string;
  readonly details: string | null;
  readonly end_ms: number;
  readonly feed: number;
  readonly key: string;
  readonly offset_min: number;
  readonly source: number;
  readonly start_ms: number;
  readonly value: number;
}

export const samplePage = (page: SamplePage) =>
  Effect.gen(function* samplePageRun() {
    const sql = yield* SqlClient.SqlClient;
    const bySource = yield* sourceFilter(page.only);
    const after =
      page.after === undefined
        ? sql`1 = 1`
        : sql`(start_ms, feed, key) > (${page.after.start_ms}, ${page.after.feed}, ${page.after.key})`;
    return yield* sql<SampleOut>`SELECT feed, key, source, start_ms, end_ms, offset_min, date, value, details FROM samples WHERE deleted = 0 AND kind = ${page.kind} AND date >= ${page.from} AND date <= ${page.to} AND ${bySource} AND ${after} ORDER BY start_ms, feed, key LIMIT ${page.limit + 1}`;
  });

export interface DayRow {
  readonly date: string;
  readonly kind: string;
  readonly last_value: number;
  readonly mean: number;
  readonly n: number;
  readonly source: number;
  readonly total: number;
}

export const dayRows = (
  kinds: readonly string[],
  from: string,
  to: string,
  only: readonly number[] | undefined
) =>
  Effect.gen(function* dayRowsRun() {
    const sql = yield* SqlClient.SqlClient;
    const bySource = yield* sourceFilter(only);
    // SQLite takes the bare value from the row MAX picks: the day's last reading.
    const fromSamples =
      yield* sql<DayRow>`SELECT date, kind, source, SUM(value) AS total, AVG(value) AS mean, COUNT(*) AS n, value AS last_value, MAX(start_ms) AS last_ms FROM samples WHERE deleted = 0 AND kind IN ${sql.in(kinds)} AND date >= ${from} AND date <= ${to} AND ${bySource} GROUP BY date, kind, source`;
    const fromDailies = yield* sql<{
      date: string;
      kind: string;
      source: number;
      value: number;
    }>`SELECT date, kind, source, value FROM dailies WHERE deleted = 0 AND kind IN ${sql.in(kinds)} AND date >= ${from} AND date <= ${to} AND ${bySource}`;
    return { fromDailies, fromSamples };
  });

export interface SleepOut {
  readonly date: string;
  readonly details: string;
  readonly end_ms: number;
  readonly key: string;
  readonly offset_min: number;
  readonly score: number | null;
  readonly source: number;
  readonly stage_seconds: string;
  readonly stages: string;
  readonly start_ms: number;
}

export const sleepRows = (
  from: string,
  to: string,
  only: readonly number[] | undefined
) =>
  Effect.gen(function* sleepRowsRun() {
    const sql = yield* SqlClient.SqlClient;
    const bySource = yield* sourceFilter(only);
    return yield* sql<SleepOut>`SELECT key, source, start_ms, end_ms, offset_min, date, score, stage_seconds, stages, details FROM sleeps WHERE deleted = 0 AND date >= ${from} AND date <= ${to} AND ${bySource} ORDER BY end_ms`;
  });

export interface WorkoutOut {
  readonly activity: string;
  readonly date: string;
  readonly details: string;
  readonly distance: number | null;
  readonly end_ms: number;
  readonly energy: number | null;
  readonly hr_avg: number | null;
  readonly hr_max: number | null;
  readonly key: string;
  readonly offset_min: number;
  readonly source: number;
  readonly start_ms: number;
  readonly steps: number | null;
}

export const workoutRows = (
  from: string,
  to: string,
  only: readonly number[] | undefined,
  activity: string | undefined
) =>
  Effect.gen(function* workoutRowsRun() {
    const sql = yield* SqlClient.SqlClient;
    const bySource = yield* sourceFilter(only);
    const byActivity =
      activity === undefined
        ? sql`1 = 1`
        : sql`activity = ${activity.toLowerCase()}`;
    return yield* sql<WorkoutOut>`SELECT key, source, activity, start_ms, end_ms, offset_min, date, distance, energy, steps, hr_avg, hr_max, details FROM workouts WHERE deleted = 0 AND date >= ${from} AND date <= ${to} AND ${bySource} AND ${byActivity} ORDER BY start_ms`;
  });

export interface CoverageRow {
  readonly count: number;
  readonly days: number;
  readonly first: string;
  readonly last: string;
  readonly of: string;
  readonly source: number;
}

export const coverageRows = (provider: string | undefined) =>
  Effect.gen(function* coverageRowsRun() {
    const sql = yield* SqlClient.SqlClient;
    const byProvider =
      provider === undefined
        ? sql`1 = 1`
        : sql`source IN (SELECT sources.id FROM sources JOIN feeds ON feeds.id = sources.feed WHERE feeds.provider = ${provider})`;
    const out: CoverageRow[] = [];
    for (const table of TABLES) {
      const label =
        table === "samples" || table === "dailies"
          ? "kind"
          : `'${TYPE_OF[table]}'`;
      out.push(
        ...(yield* sql<CoverageRow>`SELECT source, ${sql.literal(label)} AS of, MIN(date) AS first, MAX(date) AS last, COUNT(DISTINCT date) AS days, COUNT(*) AS count FROM ${sql(table)} WHERE deleted = 0 AND ${byProvider} GROUP BY source, 2`)
      );
    }
    return out;
  });

export interface ChangeRow {
  readonly date: string;
  readonly to: string | null;
  readonly deleted: number;
  readonly key: string;
  readonly kind: string | null;
  readonly seq: number;
  readonly source: number;
  readonly type: string;
}

export const changeRows = (after: number, limit: number) =>
  Effect.gen(function* changeRowsRun() {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<ChangeRow>`SELECT * FROM (
      SELECT seq, 'sample' AS type, kind, date, NULL AS "to", source, key, deleted FROM samples WHERE seq > ${after}
      UNION ALL SELECT seq, 'daily' AS type, kind, date, NULL AS "to", source, key, deleted FROM dailies WHERE seq > ${after}
      UNION ALL SELECT seq, 'sleep' AS type, NULL AS kind, date, NULL AS "to", source, key, deleted FROM sleeps WHERE seq > ${after}
      UNION ALL SELECT seq, 'workout' AS type, NULL AS kind, date, NULL AS "to", source, key, deleted FROM workouts WHERE seq > ${after}
      UNION ALL SELECT seq, 'forgotten' AS type, NULL AS kind, first AS date, last AS "to", source, '' AS key, 1 AS deleted FROM forgotten WHERE seq > ${after}
    ) ORDER BY seq LIMIT ${limit + 1}`;
  });

export type StoreError = SqlError.SqlError;
