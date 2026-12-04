// The store: one SQLite file the worker owns, opened once for writing (the recorder) and once
// for reading (the search). An event's id is its time, so everything sorted by id is sorted by
// time, a time range is an id range, and the oldest events are the first rows.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Raised when what the tables hold changes shape; a file of another version is refused. */
export const STORE_VERSION = 1;

// An id is `milliseconds * SLOTS + n`: up to SLOTS events share one millisecond, in the order
// they were stored. Past that an event takes a slot of the next millisecond.
export const SLOTS = 1024;

/** The last time (Unix milliseconds) whose ids are whole numbers JavaScript holds exactly. */
export const MAX_TIME = Math.floor(Number.MAX_SAFE_INTEGER / SLOTS) - 1;

/** The first id of the millisecond `time` (Unix milliseconds). */
export const idAt = (time: number): number => Math.floor(time) * SLOTS;

/** The time (Unix milliseconds) an id was stored under. */
export const timeOf = (id: number): number => Math.floor(id / SLOTS);

// `events.body` is the whole event as JSON, as it is returned. `facts` is what finds it: one row
// per leaf, with the row's key as the only index, so "this field has this value, newest first" is
// one seek. `tops` counts the values of fields with few distinct ones, for events::fields.
const TABLES = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value ANY
) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  hash INTEGER NOT NULL,
  body TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS fields (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  facts INTEGER NOT NULL DEFAULT 0,
  numbers INTEGER NOT NULL DEFAULT 0,
  many INTEGER NOT NULL DEFAULT 0,
  latest INTEGER NOT NULL DEFAULT 0,
  sample ANY
) STRICT;
CREATE TABLE IF NOT EXISTS facts (
  field INTEGER NOT NULL,
  value ANY NOT NULL,
  event INTEGER NOT NULL,
  PRIMARY KEY (field, value, event)
) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS tops (
  field INTEGER NOT NULL,
  value ANY NOT NULL,
  events INTEGER NOT NULL,
  PRIMARY KEY (field, value)
) STRICT, WITHOUT ROWID;
`;

/** A number column of a row; 0 when the row is missing or the column holds no number. */
export const numberOf = (row: unknown, key: string): number => {
  const value: unknown =
    typeof row === "object" && row !== null ? Reflect.get(row, key) : undefined;
  return typeof value === "number" ? value : 0;
};

/** A text column of a row; empty when the row is missing or the column holds no text. */
export const textOf = (row: unknown, key: string): string => {
  const value: unknown =
    typeof row === "object" && row !== null ? Reflect.get(row, key) : undefined;
  return typeof value === "string" ? value : "";
};

/** `text` as a LIKE pattern that finds it anywhere, with `\` as the escape character. */
export const likeAnywhere = (text: string): string =>
  `%${text.replaceAll(/[\\%_]/gu, String.raw`\$&`)}%`;

/** The file a data directory keeps the events in. */
export const storeFile = (dataDir: string): string =>
  path.resolve(dataDir, "events.sqlite");

const versionOf = (db: DatabaseSync): number | undefined => {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'version'").get();
  return typeof row?.value === "number" ? row.value : undefined;
};

/**
 * Open the store for writing, creating it when it is not there. Write-ahead logging lets the
 * search read while the recorder writes; a crash loses at most the last moments, never the file.
 */
export const openForWriting = (file: string): DatabaseSync => {
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file, { timeout: 5000 });
  // Before the first table: lets freed pages go back to the disk a few at a time.
  db.exec("PRAGMA auto_vacuum = INCREMENTAL");
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec("PRAGMA cache_size = -65536");
  db.exec("PRAGMA temp_store = MEMORY");
  // A batch dirties a page for nearly every fact it adds (an id lands anywhere in the index),
  // more than the default 1000 pages, so the default would copy the log into the file on every
  // commit. Twenty times that: about a third less time per batch, a log of up to 80 MB.
  db.exec("PRAGMA wal_autocheckpoint = 20000");
  db.exec("PRAGMA journal_size_limit = 67108864");
  db.exec(TABLES);
  const version = versionOf(db);
  if (version === undefined) {
    db.prepare(
      "INSERT INTO meta (key, value) VALUES ('version', ?), ('events', 0)"
    ).run(STORE_VERSION);
  } else if (version !== STORE_VERSION) {
    db.close();
    throw new Error(
      `${file} is a store of version ${version}; this worker reads and writes version ${STORE_VERSION}. Move the file away to start an empty store.`
    );
  }
  return db;
};

/** Open the store for reading only; `undefined` while the recorder has not created it yet. */
export const openForReading = (file: string): DatabaseSync | undefined => {
  try {
    const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
    db.exec("PRAGMA cache_size = -65536");
    db.exec("PRAGMA temp_store = MEMORY");
    if (versionOf(db) !== STORE_VERSION) {
      db.close();
      return undefined;
    }
    return db;
  } catch {
    return undefined;
  }
};

const pragma = (db: DatabaseSync, name: string): number => {
  const row = db.prepare(`PRAGMA ${name}`).get();
  const value = row === undefined ? undefined : Object.values(row)[0];
  return typeof value === "number" ? value : 0;
};

/** Bytes of one page of the file. */
export const pageBytes = (db: DatabaseSync): number => pragma(db, "page_size");

/** Bytes the stored events and their index take, not counting pages freed and not yet reused. */
export const usedBytes = (db: DatabaseSync): number =>
  (pragma(db, "page_count") - pragma(db, "freelist_count")) *
  pragma(db, "page_size");

/** Bytes of the file itself. */
export const fileBytes = (db: DatabaseSync): number =>
  pragma(db, "page_count") * pragma(db, "page_size");

export interface Span {
  readonly events: number;
  /** Unix milliseconds of the oldest and the newest stored event. */
  readonly oldest: number | undefined;
  readonly newest: number | undefined;
}

/** How many events the store holds and the time they cover; the count is kept, not counted. */
export const spanOf = (db: DatabaseSync): Span => {
  const row = db
    .prepare(
      "SELECT (SELECT value FROM meta WHERE key = 'events') AS n, (SELECT min(id) FROM events) AS first, (SELECT max(id) FROM events) AS last"
    )
    .get();
  const first: unknown = row?.first;
  const last: unknown = row?.last;
  return {
    events: typeof row?.n === "number" ? row.n : 0,
    newest: typeof last === "number" ? timeOf(last) : undefined,
    oldest: typeof first === "number" ? timeOf(first) : undefined,
  };
};
