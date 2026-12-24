// The index's tables, and what every part of the store shares: the filter every query takes,
// the meta key-values, and how a write is made all or nothing.
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import type { Source } from "./history.ts";

/** Raised when what the tables hold changes shape; a file of another version is refused. */
export const STORE_VERSION = 1;

export const TABLES = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value ANY) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS conversations (
  key INTEGER PRIMARY KEY,
  source TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  url TEXT,
  archived INTEGER NOT NULL,
  messages INTEGER NOT NULL,
  digest TEXT NOT NULL,
  UNIQUE (source, id)
) STRICT;
CREATE INDEX IF NOT EXISTS conversations_updated ON conversations (updated_at DESC);
CREATE TABLE IF NOT EXISTS messages (
  rowid INTEGER PRIMARY KEY,
  conversation INTEGER NOT NULL REFERENCES conversations (key) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  id TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at INTEGER,
  text TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS messages_conversation ON messages (conversation, seq);
CREATE TABLE IF NOT EXISTS passages (
  -- Never reused, so a vector made for a passage an import has since replaced lands nowhere.
  rowid INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation INTEGER NOT NULL REFERENCES conversations (key) ON DELETE CASCADE,
  first_seq INTEGER NOT NULL,
  text TEXT NOT NULL,
  model TEXT,
  vector BLOB
) STRICT;
CREATE INDEX IF NOT EXISTS passages_pending ON passages (model);
CREATE INDEX IF NOT EXISTS passages_conversation ON passages (conversation);
CREATE TABLE IF NOT EXISTS imports (
  source TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  file TEXT NOT NULL,
  uploaded_at INTEGER,
  skipped INTEGER,
  files_left INTEGER,
  versions_left INTEGER,
  tool_texts_left INTEGER,
  kept INTEGER,
  not_removed INTEGER
) STRICT;
CREATE VIRTUAL TABLE IF NOT EXISTS message_text USING fts5 (
  text, content = 'messages', content_rowid = 'rowid',
  tokenize = 'unicode61 remove_diacritics 2'
);
CREATE VIRTUAL TABLE IF NOT EXISTS title_text USING fts5 (
  title, content = 'conversations', content_rowid = 'key',
  tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS messages_added AFTER INSERT ON messages BEGIN
  INSERT INTO message_text (rowid, text) VALUES (new.rowid, new.text);
END;
CREATE TRIGGER IF NOT EXISTS messages_removed AFTER DELETE ON messages BEGIN
  INSERT INTO message_text (message_text, rowid, text) VALUES ('delete', old.rowid, old.text);
END;
CREATE TRIGGER IF NOT EXISTS conversations_added AFTER INSERT ON conversations BEGIN
  INSERT INTO title_text (rowid, title) VALUES (new.key, new.title);
END;
CREATE TRIGGER IF NOT EXISTS conversations_retitled AFTER UPDATE OF title ON conversations BEGIN
  INSERT INTO title_text (title_text, rowid, title) VALUES ('delete', old.key, old.title);
  INSERT INTO title_text (rowid, title) VALUES (new.key, new.title);
END;
CREATE TRIGGER IF NOT EXISTS conversations_removed AFTER DELETE ON conversations BEGIN
  INSERT INTO title_text (title_text, rowid, title) VALUES ('delete', old.key, old.title);
END;
`;

export interface Stored {
  readonly key: number;
  readonly source: Source;
  readonly id: string;
  readonly title: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly url: string | null;
  readonly archived: boolean;
  readonly messages: number;
}

export interface Filter {
  /** Only these sources; every one when null. */
  readonly sources: readonly Source[] | null;
  /** Unix milliseconds: only conversations active at or after it. */
  readonly after: number | null;
  /** Unix milliseconds: only conversations started before it. */
  readonly before: number | null;
}

/** A row as node:sqlite returns it. Read its columns with num, text and their OrNull forms. */
export type Row = Record<string, SQLOutputValue>;

/** A number column; 0 when the row is missing or the column holds no number. */
export const num = (row: Row | undefined, key: string): number => {
  const value = row?.[key];
  if (typeof value === "bigint") {
    return Number(value);
  }
  return typeof value === "number" ? value : 0;
};

/** A number column, or null when it holds none. */
export const numOrNull = (row: Row | undefined, key: string): number | null => {
  const value = row?.[key];
  return typeof value === "number" || typeof value === "bigint"
    ? Number(value)
    : null;
};

/** A text column; empty when the row is missing or the column holds no text. */
export const text = (row: Row | undefined, key: string): string => {
  const value = row?.[key];
  return typeof value === "string" ? value : "";
};

/** A text column, or null when it holds none. */
export const textOrNull = (
  row: Row | undefined,
  key: string
): string | null => {
  const value = row?.[key];
  return typeof value === "string" ? value : null;
};

export const stored = (row: Row): Stored => ({
  archived: row.archived === 1,
  createdAt: num(row, "created_at"),
  id: text(row, "id"),
  key: num(row, "key"),
  messages: num(row, "messages"),
  source: text(row, "source"),
  title: text(row, "title"),
  updatedAt: num(row, "updated_at"),
  url: textOrNull(row, "url"),
});

/** The SQL and values that keep only the rows of conversations (as `alias`) the filter keeps. */
export const filterSql = (filter: Filter, alias: string) => {
  const clauses = ["1"];
  const values: (string | number)[] = [];
  if (filter.sources !== null) {
    clauses.push(
      `${alias}.source IN (${filter.sources.map(() => "?").join(", ")})`
    );
    values.push(...filter.sources);
  }
  if (filter.after !== null) {
    clauses.push(`${alias}.updated_at >= ?`);
    values.push(filter.after);
  }
  if (filter.before !== null) {
    clauses.push(`${alias}.created_at < ?`);
    values.push(filter.before);
  }
  return { sql: clauses.join(" AND "), values };
};

/** Adds the columns an index made by an earlier version does not have. */
export const addColumns = (db: DatabaseSync) => {
  const has = new Set(
    db
      .prepare("SELECT name FROM pragma_table_info('imports')")
      .all()
      .map((row) => text(row, "name"))
  );
  for (const name of [
    "uploaded_at",
    "skipped",
    "files_left",
    "versions_left",
    "tool_texts_left",
    "kept",
    "not_removed",
  ]) {
    if (!has.has(name)) {
      db.exec(`ALTER TABLE imports ADD COLUMN ${name} INTEGER`);
    }
  }
};

export const metaText = (db: DatabaseSync, key: string): string | null => {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
  return row === undefined ? null : text(row, "value");
};

export const setMeta = (db: DatabaseSync, key: string, value: string) => {
  db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value"
  ).run(key, value);
};

/** Runs `work` in one write transaction: committed when it returns, rolled back when it throws. */
export const transaction = <A>(db: DatabaseSync, work: () => A): A => {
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
