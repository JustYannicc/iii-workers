// The two lists the layer fills itself, Later and Up next, on the tables of the lists kept here
// (archive-tables.ts), and the table that says why each thing was saved and whether again. Made at start if missing.
import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const LATER = "later";
export const UP_NEXT = "up-next";
export const nameOf = (list: string) =>
  list === UP_NEXT ? "Up next" : "Later";
export const isLater = (list: string) => list === LATER || list === UP_NEXT;

export const migrateLater = Effect.gen(function* migrateLater() {
  const sql = yield* SqlClient.SqlClient;
  // again: saved after it was finished, so only a play begun since then finishes it.
  yield* sql`CREATE TABLE IF NOT EXISTS watching_saved (
    service TEXT NOT NULL,
    account TEXT NOT NULL,
    item_id TEXT NOT NULL,
    why TEXT,
    again INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (service, account, item_id)
  )`;
  // place: where it was asked for. One line for a thing and a place.
  yield* sql`CREATE TABLE IF NOT EXISTS watching_requests (
    id TEXT PRIMARY KEY,
    place TEXT NOT NULL,
    item JSON NOT NULL,
    at TEXT NOT NULL,
    note TEXT,
    withdrawn INTEGER NOT NULL DEFAULT 0
  )`;
  yield* sql`INSERT OR IGNORE INTO watching_own_lists ${sql.insert([
    { id: LATER, kind: "watch_later", name: nameOf(LATER) },
    { id: UP_NEXT, kind: "other", name: nameOf(UP_NEXT) },
  ])}`;
});
