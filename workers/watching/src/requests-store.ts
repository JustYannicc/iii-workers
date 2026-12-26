// What was asked for and where (later-tables.ts), read and changed. A thing has one line for each
// place it was asked for at; withdrawn, the line stays.
import { randomUUID } from "node:crypto";

import { Clock, Effect, Schema } from "effect";
import type { Types } from "effect";
import { SqlClient } from "effect/sql";

import { together, withIdsOf } from "./by-thing.ts";
import { byCatalogue } from "./same-thing.ts";
import { Item } from "./shapes.ts";
import type { Request } from "./standing.contracts.ts";

const RequestRow = Schema.Struct({
  at: Schema.String,
  id: Schema.String,
  // The database worker parses a JSON column on some reads and not others.
  item: Schema.Union([Item, Schema.fromJsonString(Item)]),
  note: Schema.NullOr(Schema.String),
  place: Schema.String,
  withdrawn: Schema.Finite,
});
type Line = typeof RequestRow.Type;
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(RequestRow));

export const asRequest = (row: Line): Request => {
  const request: Types.Mutable<Request> = {
    asked_at: row.at,
    id: row.id,
    item: row.item,
    state: row.withdrawn === 1 ? "withdrawn" : "open",
    where: row.place,
  };
  if (row.note !== null) {
    request.note = row.note;
  }
  return request;
};

const isOpen = ({ withdrawn }: Line) => withdrawn === 0;

/** The newest first. */
const newestFirst = (lines: readonly Line[]) =>
  lines.toSorted(
    (a, b) => Date.parse(b.at) - Date.parse(a.at) || (a.id < b.id ? -1 : 1)
  );

/** Every request in one state, the newest first. */
export const readRequests = (isWithdrawn: boolean) =>
  Effect.gen(function* readingRequests() {
    const sql = yield* SqlClient.SqlClient;
    const rows =
      yield* sql`SELECT * FROM watching_requests WHERE withdrawn = ${isWithdrawn ? 1 : 0}`.pipe(
        Effect.flatMap(decodeRows)
      );
    return newestFirst(rows);
  });

export interface Asking {
  readonly asked_at?: string;
  readonly item: Item;
  readonly note?: string | null;
  readonly where: string;
}

/** What was said about several lines of one thing, each once. */
const notesOf = (lines: readonly Line[]) => {
  const notes = new Set(lines.flatMap(({ note }) => note ?? []));
  return notes.size === 0 ? null : [...notes].join("; ");
};

/**
 * The line a request makes of those that were there for the thing at that place: of open ones it
 * keeps the first day it was asked for and everything said, of withdrawn ones only the ids.
 */
const lineOf = (
  { asked_at: askedAt, item, note, where }: Asking,
  before: readonly Line[],
  now: string
): Line => {
  const open = before.filter(isOpen);
  return {
    at: askedAt ?? open.at(-1)?.at ?? now,
    id: before[0]?.id ?? randomUUID(),
    item: withIdsOf(
      item,
      before.map((line) => line.item)
    ),
    note: note === undefined ? notesOf(open.toReversed()) : note,
    place: where,
    withdrawn: 0,
  };
};

const written = (line: Line) => ({ ...line, item: JSON.stringify(line.item) });

/**
 * Whether a line can be the item's. A server can give one id to another film later: a catalogue
 * tells the two apart, and where none knows both, the title does.
 */
const canBe = (item: Item) => (line: Line) => {
  const { id, service, title } = line.item;
  const isSameId = service === item.service && id === item.id;
  return byCatalogue(item, line.item) ?? (!isSameId || title === item.title);
};

/**
 * The lines that are the item's, also by way of another line that shares an id with both.
 */
const linesOf = (item: Item, lines: readonly Line[]) => {
  const parts: readonly (Line | undefined)[] = [
    undefined,
    ...lines.filter(canBe(item)),
  ];
  const [group] = together(parts, (line) => line?.item ?? item);
  return (group?.parts ?? []).filter((line) => line !== undefined);
};

/** Keeps a request, and says what that changed. */
export const keepRequest = (asking: Asking) =>
  Effect.gen(function* keepingRequest() {
    const sql = yield* SqlClient.SqlClient;
    const there =
      yield* sql`SELECT * FROM watching_requests WHERE place = ${asking.where}`.pipe(
        Effect.flatMap(decodeRows)
      );
    const mine = newestFirst(linesOf(asking.item, there));
    const before = [
      ...mine.filter(isOpen),
      ...mine.filter((line) => !isOpen(line)),
    ];
    const now = new Date(yield* Clock.currentTimeMillis).toISOString();
    const row = lineOf(asking, before, now);
    const { id, ...fields } = written(row);
    const [first, ...others] = before;
    if (first === undefined) {
      yield* sql`INSERT INTO watching_requests ${sql.insert({ id, ...fields })}`;
      return { change: "recorded" as const, row };
    }
    // An id the thing has gained can make two lines of one thing.
    for (const other of others) {
      yield* sql`DELETE FROM watching_requests WHERE id = ${other.id}`;
    }
    if (first.withdrawn === 1) {
      yield* sql`UPDATE watching_requests SET ${sql.update(fields)} WHERE id = ${id}`;
      return { change: "recorded" as const, row };
    }
    const isUnchanged =
      others.length === 0 &&
      JSON.stringify(written(first)) === JSON.stringify(written(row));
    if (isUnchanged) {
      return { change: "unchanged" as const, row };
    }
    yield* sql`UPDATE watching_requests SET ${sql.update(fields)} WHERE id = ${id}`;
    return { change: "changed" as const, row };
  });

/** The open requests for a thing, wherever it was asked for, the newest first. */
export const requestsFor = (item: Item, known: readonly Item[]) =>
  readRequests(false).pipe(
    Effect.map((lines) => linesOf(withIdsOf(item, known), lines))
  );

/** Marks a request withdrawn, and says whether it was open. */
export const withdraw = (id: string) =>
  Effect.gen(function* withdrawing() {
    const sql = yield* SqlClient.SqlClient;
    const open =
      yield* sql`SELECT id FROM watching_requests WHERE id = ${id} AND withdrawn = 0`;
    if (open.length === 0) {
      return false;
    }
    yield* sql`UPDATE watching_requests SET withdrawn = 1 WHERE id = ${id}`;
    return true;
  });
