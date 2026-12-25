// The tables beside watching_plays, made at start if missing. An archive's play is an ordinary row
// of watching_plays with a line in watching_archive_plays saying which archive brought it under
// which key, and which play it is hidden behind (same_as) when the history has that play already.
// said is what the archive told of it, kept once the person corrects it, so a service's report of
// the same viewing is still known for it.
// So nothing a service recorded is ever changed for an archive, and taking the archive out is
// deleting its own rows.
import { Array as Arr, Effect, pipe } from "effect";
import { SqlClient } from "effect/sql";

export const migrateArchives = Effect.gen(function* migrateArchives() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS watching_archive_plays (
    play_id TEXT PRIMARY KEY,
    archive TEXT NOT NULL,
    play_key TEXT NOT NULL,
    same_as TEXT,
    said JSON,
    UNIQUE (archive, play_key)
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS watching_archive_plays_said ON watching_archive_plays (play_id) WHERE said IS NOT NULL`;
  yield* sql`CREATE INDEX IF NOT EXISTS watching_archive_plays_same_as ON watching_archive_plays (same_as) WHERE same_as IS NOT NULL`;
  yield* sql`CREATE TABLE IF NOT EXISTS watching_ratings (
    archive TEXT NOT NULL,
    rating_key TEXT NOT NULL,
    item JSON NOT NULL,
    rating REAL NOT NULL,
    rated_at TEXT,
    rated_ms INTEGER NOT NULL,
    PRIMARY KEY (archive, rating_key)
  )`;
  // Lists kept here and not in a service. archive: who brought the list, or the item onto it.
  yield* sql`CREATE TABLE IF NOT EXISTS watching_own_lists (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    description TEXT,
    archive TEXT
  )`;
  // account: the item's own, '' for one that names none, since an id is unique only within its
  // service and account. removed: taken off by the person. The line stays, so bringing the archive in again does not
  // put it back.
  yield* sql`CREATE TABLE IF NOT EXISTS watching_own_list_items (
    list_id TEXT NOT NULL,
    service TEXT NOT NULL,
    account TEXT NOT NULL,
    item_id TEXT NOT NULL,
    item JSON NOT NULL,
    position INTEGER NOT NULL,
    added_at TEXT,
    archive TEXT,
    removed INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (list_id, service, account, item_id)
  )`;
});

/** How many rows one INSERT carries: well inside SQLite's 32766 parameters. */
const ROWS = 100;

/** `values` in parts one statement can carry. */
export const inParts = <A>(values: readonly A[]) => Arr.chunksOf(values, ROWS);

/** A part as the rows of one INSERT. */
export const rowsFor = <A, B>(
  part: Arr.NonEmptyReadonlyArray<A>,
  row: (value: A) => B
) => pipe(part, Arr.map(row));
