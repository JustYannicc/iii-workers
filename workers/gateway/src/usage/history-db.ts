import { closeSync, existsSync, mkdirSync, openSync, statSync } from "node:fs";
import fsPath from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { Effect, Option, Schema } from "effect";

import { HistoryReadFailure } from "../history-contract.ts";
import { usageDay } from "./calendar.ts";
import type { HistoryKey } from "./history-ids.ts";
import { migrateHistoryPrivacy } from "./history-migration.ts";
import { init } from "./history-schema.ts";

export interface HistoryEvent {
  readonly id: string;
  readonly at: number;
  readonly hour: number;
  readonly lab: string;
  readonly model: string;
  readonly account: string;
  readonly status: number | null;
  readonly failed: boolean;
  readonly tokens: readonly [number, number, number, number, number, number];
  readonly known: number;
}

export interface Cursor {
  readonly ms: number;
  readonly id: number;
}

export interface ImportRun {
  readonly from: number;
  readonly to: number;
  readonly cursor: Cursor | null;
}

export interface ImportCheckpoint {
  readonly from: number;
  readonly to: number;
  readonly position: ImportPosition | null;
}

// With no id, ms is the last millisecond of the next slice rather than a keyset cursor.
export interface ImportPosition {
  readonly ms: number;
  readonly id: number | null;
}

export interface HistoryQuotaResult {
  readonly bytesBefore: number;
  readonly bytesAfter: number;
  readonly rowsPruned: number;
}

const optionalTime = Schema.NullOr(Schema.Int);
const ProgressRow = Schema.Struct({
  started: optionalTime,
  covered_to: optionalTime,
  synced: optionalTime,
  attempted: optionalTime,
  error: Schema.NullOr(Schema.String),
  range_from: optionalTime,
  range_to: optionalTime,
  before_ms: optionalTime,
  before_id: optionalTime,
});
type Progress = typeof ProgressRow.Type;
const decodeProgress = Schema.decodeUnknownSync(ProgressRow);

export const openHistory = (
  Database: typeof DatabaseSync,
  path: string,
  key: HistoryKey
) => {
  mkdirSync(fsPath.dirname(path), { mode: 0o700, recursive: true });
  closeSync(openSync(path, "a", 0o600));
  const db = new Database(path);
  try {
    db.exec(init);
    migrateHistoryPrivacy(db, key);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
};

export const localHistory = <A>(action: () => A) =>
  Effect.try({
    try: action,
    catch: (error) =>
      error instanceof HistoryReadFailure
        ? error
        : new HistoryReadFailure({
            message: "The gateway could not read or write its history file.",
          }),
  });

export const transaction = <A>(db: DatabaseSync, work: () => A) => {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
};

export const progressOf = (db: DatabaseSync, source: string) => {
  const row = db.prepare("SELECT * FROM progress WHERE source = ?").get(source);
  return row === undefined ? undefined : decodeProgress(row);
};

export const checkpointOf = (
  progress: Progress | undefined
): ImportCheckpoint | null =>
  progress === undefined ||
  progress.range_from === null ||
  progress.range_to === null
    ? null
    : {
        from: progress.range_from,
        to: progress.range_to,
        position:
          progress.before_ms === null
            ? null
            : { ms: progress.before_ms, id: progress.before_id },
      };

export const markAttempt = (db: DatabaseSync, source: string, now: number) => {
  db.prepare(`
    INSERT INTO progress(source, attempted) VALUES (?, ?)
    ON CONFLICT DO UPDATE SET attempted = excluded.attempted
  `).run(source, now);
};

export const markError = (
  db: DatabaseSync,
  source: string,
  message: string
) => {
  db.prepare("UPDATE progress SET error = ? WHERE source = ?").run(
    message,
    source
  );
};

export const beginRun = (
  db: DatabaseSync,
  source: string,
  run: ImportCheckpoint
) => {
  db.prepare(`
    UPDATE progress SET range_from = ?, range_to = ?, before_ms = NULL, before_id = NULL
    WHERE source = ?
  `).run(run.from, run.to, source);
};

const decodeZone = Schema.decodeUnknownOption(Schema.String);
export const storedZone = (db: DatabaseSync, source: string) =>
  decodeZone(
    db
      .prepare("SELECT time_zone FROM history_zone WHERE source = ?")
      .get(source)?.time_zone
  );

const insertEvents = (
  db: DatabaseSync,
  source: string,
  events: readonly HistoryEvent[]
) => {
  const insert = db.prepare(`
    INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (source, id) DO NOTHING
  `);
  const zone = storedZone(db, source);
  if (Option.isNone(zone)) {
    throw new TypeError("History has no configured time zone");
  }
  let added = 0;
  for (const row of events) {
    added += Number(
      insert.run(
        source,
        row.id,
        row.at,
        usageDay(row.at, zone.value),
        row.hour,
        row.lab,
        row.model,
        row.account,
        Number(row.failed),
        row.status,
        row.known,
        ...row.tokens
      ).changes
    );
  }
  return added;
};

/** Reconciliation adds rows without changing the main import's bounds or cursor. */
export const saveReconciledPage = insertEvents;

/** The events, rollups and next cursor become visible together. Only inserted rows reach the trigger. */
export const savePage = (
  db: DatabaseSync,
  source: string,
  run: ImportCheckpoint,
  events: readonly HistoryEvent[],
  next: ImportPosition | null,
  now: number
) =>
  transaction(db, () => {
    const added = insertEvents(db, source, events);
    if (next === null) {
      const first =
        db
          .prepare("SELECT min(at) AS first FROM events WHERE source = ?")
          .get(source)?.first ?? null;
      db.prepare(`
      UPDATE progress SET started = ?, covered_to = ?, synced = ?, error = NULL,
        range_from = NULL, range_to = NULL, before_ms = NULL, before_id = NULL
      WHERE source = ?
    `).run(first, run.to, now, source);
    } else {
      db.prepare(
        "UPDATE progress SET before_ms = ?, before_id = ?, error = NULL WHERE source = ?"
      ).run(next.ms, next.id, source);
    }
    return added;
  });

const fileSize = (path: string) => (existsSync(path) ? statSync(path).size : 0);

const fileBytes = (path: string) =>
  fileSize(path) + fileSize(`${path}-wal`) + fileSize(`${path}-shm`);

const deleteOldestEvents = (db: DatabaseSync, limit: number) =>
  Number(
    transaction(
      db,
      () =>
        db
          .prepare(`
          DELETE FROM events WHERE (source, id) IN (
            SELECT source, id FROM events ORDER BY at, source, id LIMIT ?
          )
        `)
          .run(limit).changes
    )
  );

/** Shrink the history file by dropping its oldest events until it fits the configured quota. */
export const pruneToSize = (
  db: DatabaseSync,
  path: string,
  targetBytes: number,
  maxBytes: number
): HistoryQuotaResult => {
  if (path === ":memory:") {
    return { bytesBefore: 0, bytesAfter: 0, rowsPruned: 0 };
  }
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const bytesBefore = fileBytes(path);
  let bytesAfter = bytesBefore;
  let rowsPruned = 0;
  let eventCount = Number(
    db.prepare("SELECT count(*) AS count FROM events").get()?.count ?? 0
  );
  while (bytesAfter > targetBytes) {
    if (eventCount === 0) {
      throw new HistoryReadFailure({
        message:
          "The gateway history database cannot fit the configured byte limit, even after pruning its events.",
      });
    }
    const proportion = Math.min(
      0.9,
      Math.max(0.05, ((bytesAfter - targetBytes) / bytesAfter) * 1.5)
    );
    const limit = Math.max(1, Math.ceil(eventCount * proportion));
    const removed = deleteOldestEvents(db, limit);
    if (removed === 0) {
      throw new HistoryReadFailure({
        message:
          "The gateway history database could not prune enough old events to fit the configured byte limit.",
      });
    }
    rowsPruned += removed;
    eventCount -= removed;
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    db.exec("VACUUM");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    bytesAfter = fileBytes(path);
  }
  const pageSize = Number(
    db.prepare("PRAGMA page_size").get()?.page_size ?? 4096
  );
  const maxPages = Math.max(1, Math.floor(maxBytes / pageSize));
  db.exec(`PRAGMA max_page_count = ${maxPages}`);
  return { bytesBefore, bytesAfter, rowsPruned };
};

export const claimPriceRefresh = (
  db: DatabaseSync,
  catalog: string,
  now: number
) =>
  db
    .prepare(`
    INSERT INTO prices(catalog, attempted) VALUES (?, ?)
    ON CONFLICT DO UPDATE SET attempted = excluded.attempted WHERE prices.attempted <= excluded.attempted - 86400000
  `)
    .run(catalog, now).changes !== 0;

export const savePrices = (
  db: DatabaseSync,
  catalog: string,
  data: string | null,
  attempted: number
) => {
  // Keep the last good snapshot. A failed refresh is eligible again in 30 seconds.
  if (data === null) {
    db.prepare(
      "UPDATE prices SET attempted = attempted - 86400000 + 30000 WHERE catalog = ? AND attempted = ?"
    ).run(catalog, attempted);
    return;
  }
  db.prepare(
    "UPDATE prices SET data = ? WHERE catalog = ? AND attempted = ?"
  ).run(data, catalog, attempted);
};
