import { mkdirSync, openSync, closeSync } from "node:fs";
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

export const savePrices = (db: DatabaseSync, catalog: string, data: string) => {
  db.prepare("UPDATE prices SET data = ? WHERE catalog = ?").run(data, catalog);
};
