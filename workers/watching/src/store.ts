/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The watch history as one table in the engine's database (iii's `database` worker, SQLite),
// through Effect's SqlClient: the table, reading it, and a person's corrections. Recording what
// services report is in record.ts. Forgotten plays stay as rows marked forgotten, so a service
// reporting them again cannot bring them back.
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql";

import { migrateArchives } from "./archive-tables.ts";
import { Correctable, HistoryUnavailable, WatchEvent } from "./contracts.ts";
import { migrateLater } from "./later-tables.ts";
import { Began, Intent, Item } from "./shapes.ts";

/** Columns a table from before them does not have yet. */
const ADDED = ["began", "intent"] as const;

const addColumns = Effect.gen(function* addColumns() {
  const sql = yield* SqlClient.SqlClient;
  const there = yield* sql<{
    readonly name: string;
  }>`SELECT name FROM pragma_table_info('watching_plays')`;
  const names = new Set(there.map(({ name }) => name));
  for (const column of ADDED.filter((each) => !names.has(each))) {
    yield* sql`ALTER TABLE watching_plays ADD COLUMN ${sql.literal(column)} TEXT`;
  }
});

export const migrate = Effect.gen(function* migrateHistory() {
  const sql = yield* SqlClient.SqlClient;
  // play_keys: every key a service gave the play, as |key|key|. locked: the fields a person
  // corrected, which no report changes again.
  yield* sql`CREATE TABLE IF NOT EXISTS watching_plays (
    id TEXT PRIMARY KEY,
    service TEXT NOT NULL,
    item_id TEXT NOT NULL,
    reported_item_id TEXT NOT NULL,
    account TEXT,
    viewer TEXT,
    play_keys TEXT NOT NULL DEFAULT '|',
    item JSON NOT NULL,
    started_at TEXT NOT NULL,
    started_ms INTEGER NOT NULL,
    at TEXT NOT NULL,
    at_ms INTEGER NOT NULL,
    position_seconds INTEGER,
    finished INTEGER NOT NULL,
    source TEXT NOT NULL,
    device TEXT,
    note TEXT,
    locked TEXT NOT NULL DEFAULT '',
    forgotten INTEGER NOT NULL DEFAULT 0,
    began TEXT,
    intent TEXT
  )`;
  yield* addColumns;
  yield* sql`CREATE INDEX IF NOT EXISTS watching_plays_at ON watching_plays (at_ms, id)`;
  yield* sql`CREATE INDEX IF NOT EXISTS watching_plays_item ON watching_plays (service, item_id, at_ms)`;
  yield* migrateArchives;
  yield* migrateLater;
});

export const Row = Schema.Struct({
  account: Schema.NullOr(Schema.String),
  at: Schema.String,
  at_ms: Schema.Finite,
  began: Schema.NullOr(Began),
  device: Schema.NullOr(Schema.String),
  finished: Schema.Finite,
  forgotten: Schema.Finite,
  id: Schema.String,
  intent: Schema.NullOr(Intent),
  // The database worker parses a JSON column on some reads and not others.
  item: Schema.Union([Item, Schema.fromJsonString(Item)]),
  item_id: Schema.String,
  locked: Schema.String,
  note: Schema.NullOr(Schema.String),
  play_keys: Schema.String,
  position_seconds: Schema.NullOr(Schema.Finite),
  reported_item_id: Schema.String,
  service: Schema.String,
  source: Schema.String,
  started_at: Schema.String,
  started_ms: Schema.Finite,
  viewer: Schema.NullOr(Schema.String),
});
export type Row = typeof Row.Type;

const decodeEvent = Schema.decodeUnknownEffect(WatchEvent);
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row));

/**
 * The history's database failed, said without what it said: a database's message can hold the
 * statement and the values of the row it refused, and a row that does not read as a play is
 * quoted in its schema error, while this reason reaches the caller and the wide event. Only the
 * kind of failure is kept.
 */
export const unavailable = (error: SqlError.SqlError | Schema.SchemaError) =>
  new HistoryUnavailable({
    reason:
      error._tag === "SqlError"
        ? `its database failed the statement (${error.reason._tag}); what the database said is not passed on, since it can hold the play's values`
        : "a row of it does not read as a play; the row is not passed on",
  });

export const bit = (value: boolean) => (value ? 1 : 0);

/** The keys a row holds, in the order they came. */
export const keysOf = (row: Row) =>
  row.play_keys.split("|").filter((key) => key !== "");

/** The fields that hold something else than `nothing`. */
const besides = (
  nothing: null | undefined,
  fields: Readonly<
    Record<string, string | readonly string[] | null | undefined>
  >
) =>
  Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== nothing)
  );

/** A row as the play the contracts speak of. */
export const toEvent = (row: Row) => {
  const { item } = row;
  const duration = item.duration_seconds;
  const position = row.position_seconds ?? undefined;
  const [key] = keysOf(row);
  return decodeEvent({
    ...(row.account === null ? {} : { account: row.account }),
    at: row.at,
    corrected: row.locked !== "" || row.note !== null,
    ...besides(null, {
      began: row.began,
      corrected_fields: row.locked === "" ? null : row.locked.split(","),
      intent: row.intent,
    }),
    ...(row.device === null ? {} : { device: row.device }),
    finished: row.finished === 1,
    ...(position !== undefined && duration !== undefined && duration > 0
      ? { fraction: Math.min(1, position / duration) }
      : {}),
    id: row.id,
    item,
    ...(key === undefined ? {} : { key }),
    ...(row.note === null ? {} : { note: row.note }),
    ...(position === undefined ? {} : { position_seconds: position }),
    service: row.service,
    source: row.source,
    started_at: row.started_at,
    ...(row.viewer === null ? {} : { viewer: row.viewer }),
  });
};

export const rows = (
  statement: Effect.Effect<readonly unknown[], SqlError.SqlError>
) => statement.pipe(Effect.flatMap(decodeRows), Effect.mapError(unavailable));

/** Leaves out an archive's plays that stand behind another play of the same thing. */
export const notHidden = (sql: SqlClient.SqlClient) =>
  sql`id NOT IN (SELECT play_id FROM watching_archive_plays WHERE same_as IS NOT NULL)`;

/** The row under an id as a person sees it: not one hidden behind another, nor a forgotten one. */
export const shownById = (id: string) =>
  Effect.gen(function* findShown() {
    const sql = yield* SqlClient.SqlClient;
    const found = yield* rows(
      sql`SELECT * FROM watching_plays WHERE id = ${id} AND forgotten = 0 AND ${notHidden(sql)}`
    );
    return found[0];
  });

/** The row under an id, forgotten ones included. */
export const byId = (id: string) =>
  Effect.gen(function* findById() {
    const sql = yield* SqlClient.SqlClient;
    const found = yield* rows(
      sql`SELECT * FROM watching_plays WHERE id = ${id}`
    );
    return found[0];
  });

/** The row under an id that was just written: its absence is a broken database. */
export const written = (id: string) =>
  Effect.flatMap(byId(id), (row) =>
    row === undefined
      ? Effect.fail(
          new HistoryUnavailable({
            reason: `play ${id} was written and cannot be read back`,
          })
        )
      : Effect.succeed(row)
  );

const encodeCursor = (row: Row) =>
  Buffer.from(`${row.at_ms}\n${row.id}`, "utf-8").toString("base64url");
const decodeCursor = (cursor: string) => {
  const [ms, id] = Buffer.from(cursor, "base64url")
    .toString("utf-8")
    .split("\n");
  return { atMs: Number(ms), id: id ?? "" };
};

export interface Filter {
  readonly account?: string;
  readonly cursor?: string;
  readonly finished?: boolean;
  readonly intent?: Intent | "unknown";
  readonly itemId?: string;
  readonly limit: number;
  readonly service?: string;
  readonly since?: string;
  readonly until?: string;
  readonly viewer?: string;
}

/** Newest first, a page at a time. */
export const listPlays = (filter: Filter) =>
  Effect.gen(function* listing() {
    const sql = yield* SqlClient.SqlClient;
    const where = [sql`forgotten = 0`, notHidden(sql)];
    if (filter.service !== undefined) {
      where.push(sql`service = ${filter.service}`);
    }
    if (filter.itemId !== undefined) {
      where.push(sql`item_id = ${filter.itemId}`);
    }
    if (filter.finished !== undefined) {
      where.push(sql`finished = ${bit(filter.finished)}`);
    }
    // One the person said nobody can tell of is answered: it is not asked about again.
    if (filter.intent === "unknown") {
      where.push(
        sql`intent IS NULL AND instr(',' || locked || ',', ',intent,') = 0`
      );
    } else if (filter.intent !== undefined) {
      where.push(sql`intent = ${filter.intent}`);
    }
    if (filter.since !== undefined) {
      where.push(sql`at_ms >= ${Date.parse(filter.since)}`);
    }
    if (filter.until !== undefined) {
      where.push(sql`at_ms < ${Date.parse(filter.until)}`);
    }
    if (filter.account !== undefined) {
      where.push(sql`account = ${filter.account}`);
    }
    if (filter.viewer !== undefined) {
      where.push(sql`viewer = ${filter.viewer}`);
    }
    if (filter.cursor !== undefined) {
      const { atMs, id } = decodeCursor(filter.cursor);
      where.push(sql`(at_ms < ${atMs} OR (at_ms = ${atMs} AND id < ${id}))`);
    }
    const found = yield* rows(
      sql`SELECT * FROM watching_plays WHERE ${sql.and(where)} ORDER BY at_ms DESC, id DESC LIMIT ${filter.limit + 1}`
    );
    const page = found.slice(0, filter.limit);
    const last = page.at(-1);
    const next =
      found.length > filter.limit && last !== undefined
        ? encodeCursor(last)
        : null;
    return { next, page };
  });

export interface Correction {
  readonly at?: string;
  readonly began?: Began | null;
  readonly finished?: boolean;
  readonly intent?: Intent | null;
  readonly item?: Item;
  readonly note?: string | null;
  readonly position_seconds?: number;
  readonly started_at?: string;
}

const LOCKABLE = Correctable.literals;

/** A person's correction: only the fields given are set, and they are locked against later reports. */
export const correctPlay = (row: Row, correction: Correction) =>
  Effect.gen(function* correcting() {
    const sql = yield* SqlClient.SqlClient;
    const locked = new Set(
      row.locked.split(",").filter((field) => field !== "")
    );
    for (const field of LOCKABLE) {
      if (correction[field] !== undefined) {
        locked.add(field);
      }
    }
    const {
      at,
      began,
      finished,
      intent,
      item,
      note,
      position_seconds,
      started_at,
    } = correction;
    const fields = {
      locked: [...locked].join(","),
      ...(at === undefined ? {} : { at, at_ms: Date.parse(at) }),
      ...besides(undefined, { began, intent }),
      ...(finished === undefined ? {} : { finished: bit(finished) }),
      ...(item === undefined
        ? {}
        : {
            item: JSON.stringify(item),
            item_id: item.id,
            service: item.service,
          }),
      ...(note === undefined ? {} : { note }),
      ...(position_seconds === undefined ? {} : { position_seconds }),
      ...(started_at === undefined
        ? {}
        : { started_at, started_ms: Date.parse(started_at) }),
    };
    // An archive's play keeps what the archive said of it, the first time it is corrected.
    yield* sql`UPDATE watching_archive_plays SET said = ${JSON.stringify({
      at_ms: row.at_ms,
      finished: row.finished,
      item: row.item,
      position_seconds: row.position_seconds,
      started_ms: row.started_ms,
    })} WHERE play_id = ${row.id} AND said IS NULL`.pipe(
      Effect.mapError(unavailable)
    );
    yield* sql`UPDATE watching_plays SET ${sql.update(fields)} WHERE id = ${row.id}`.pipe(
      Effect.mapError(unavailable)
    );
    return yield* written(row.id);
  });

export const forgetPlay = (id: string) =>
  Effect.gen(function* forgetting() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE watching_plays SET forgotten = 1 WHERE id = ${id}`.pipe(
      Effect.mapError(unavailable)
    );
  });
