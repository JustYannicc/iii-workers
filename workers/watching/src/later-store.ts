// What stands on Later and Up next (later-tables.ts), read and changed. A thing is on one of them
// at most. One taken off keeps its line on Later, so a service's list that still holds it does not
// bring it back.
import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { keysOf, together, withIdsOf } from "./by-thing.ts";
import { readPlays } from "./finished.ts";
import type { Plays } from "./finished.ts";
import { LATER, UP_NEXT } from "./later-tables.ts";
import { Item } from "./shapes.ts";

const KeptRow = Schema.Struct({
  again: Schema.NullOr(Schema.Finite),
  added_at: Schema.String,
  // The database worker parses a JSON column on some reads and not others.
  item: Schema.Union([Item, Schema.fromJsonString(Item)]),
  list_id: Schema.String,
  position: Schema.Finite,
  removed: Schema.Finite,
  why: Schema.NullOr(Schema.String),
});
/** A thing on one of the two lists, or taken off it. */
export type Kept = typeof KeptRow.Type;
const decodeKept = Schema.decodeUnknownEffect(Schema.Array(KeptRow));

/** Both lists whole, the queue first, each in its order, those taken off included. */
export const readKept = Effect.gen(function* readKept() {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql`SELECT i.list_id, i.item, i.position, i.added_at, i.removed, s.why, s.again
    FROM watching_own_list_items i
    LEFT JOIN watching_saved s ON s.service = i.service AND s.account = i.account AND s.item_id = i.item_id
    WHERE i.list_id IN (${LATER}, ${UP_NEXT})
    ORDER BY i.list_id = ${LATER}, i.position, i.service, i.account, i.item_id`.pipe(
    Effect.flatMap(decodeKept)
  );
});

const now = Clock.currentTimeMillis.pipe(
  Effect.map((ms) => new Date(ms).toISOString())
);

const DAY_MS = 86_400_000;
const aDayAgo = Clock.currentTimeMillis.pipe(
  Effect.map((ms) => new Date(ms - DAY_MS).toISOString())
);

/** The earlier of two times, of which one may not be known. */
export const earlier = (a: string | undefined, b: string | undefined) => {
  if (a === undefined || b === undefined) {
    return a ?? b;
  }
  return Date.parse(b) < Date.parse(a) ? b : a;
};

/** Both lists, and the plays that can have finished what is on them, or `item` just now. */
export const readBoth = (item?: Item) =>
  Effect.gen(function* readingBoth() {
    const rows = yield* readKept;
    const on = rows.filter(({ removed }) => removed === 0);
    let since: string | undefined =
      item === undefined ? undefined : yield* aDayAgo;
    for (const { added_at: at } of on) {
      since = earlier(since, at);
    }
    const plays = yield* readPlays({
      begun: false,
      ids: [
        ...on.map((row) => row.item),
        ...(item === undefined ? [] : [item]),
      ].map(({ id }) => id),
      since,
    });
    return { plays, rows };
  });

/** Since when a line waits. */
export const sinceOf = ({ added_at: at, again }: Kept) => ({
  again: again === 1,
  at,
});

/** What still waits: not taken off, and not finished since it was saved. */
export const stillWaits = (plays: Plays) => (row: Kept) =>
  row.removed === 0 && !plays.isFinished(keysOf(row.item), sinceOf(row));

const keyOf = ({ account = "", id, service }: Item) => ({
  account,
  item_id: id,
  service,
});

/** The rows gone from both lists, with their reasons. */
const clear = (rows: readonly Kept[]) =>
  Effect.gen(function* clearing() {
    const sql = yield* SqlClient.SqlClient;
    for (const { item } of rows) {
      const { account, item_id, service } = keyOf(item);
      const same = sql`service = ${service} AND account = ${account} AND item_id = ${item_id}`;
      yield* sql`DELETE FROM watching_own_list_items WHERE list_id IN (${LATER}, ${UP_NEXT}) AND ${same}`;
      yield* sql`DELETE FROM watching_saved WHERE ${same}`;
    }
  });

interface Line {
  readonly again: boolean;
  readonly addedAt: string;
  readonly item: Item;
  readonly list: string;
  readonly position: number;
  readonly removed: boolean;
  readonly why: string | undefined;
}

const write = ({ addedAt, again, item, list, position, removed, why }: Line) =>
  Effect.gen(function* writing() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO watching_own_list_items ${sql.insert({
      ...keyOf(item),
      added_at: addedAt,
      item: JSON.stringify(item),
      list_id: list,
      position,
      removed: removed ? 1 : 0,
    })}`;
    yield* sql`INSERT INTO watching_saved ${sql.insert({
      ...keyOf(item),
      again: again ? 1 : 0,
      why: why ?? null,
    })}`;
  });

/** Later shows the newest first. */
const laterPosition = (addedAt: string) => -Date.parse(addedAt);

export interface Asked {
  readonly item: Item;
  readonly place?: number | null;
  readonly why?: string | null;
}

/** Where a thing stands once saved. */
export interface Stands {
  readonly addedAt: string;
  readonly item: Item;
  readonly list: string;
  readonly place: number | undefined;
  readonly why: string | undefined;
}

/** Why several lines of one thing were saved: each reason once. */
export const reasonOf = (rows: readonly Kept[]) => {
  const reasons = new Set(rows.flatMap(({ why }) => why ?? []));
  return reasons.size === 0 ? undefined : [...reasons].join("; ");
};

/** The lines of a thing, those that only another of its lines leads to included. */
const linesOf = (item: Item, rows: readonly Kept[]): Kept[] => {
  const parts: { readonly item: Item; readonly row?: Kept }[] = [
    { item },
    ...rows.map((row) => ({ item: row.item, row })),
  ];
  const [own] = together(parts, (part) => part.item);
  return own?.parts.flatMap(({ row }) => row ?? []) ?? [];
};

/** Which line of the queue it goes on, -1 for none: where it was unless something is asked. */
const placeOf = (
  asked: number | null | undefined,
  wasAt: number,
  others: number
) => {
  if (asked === undefined) {
    return wasAt;
  }
  return asked === null ? -1 : Math.min(asked - 1, others);
};

/** Numbers the rest of the queue around the line `at`, or without a gap for -1. */
const closeUp = (others: readonly Kept[], at: number) =>
  Effect.gen(function* closingUp() {
    const sql = yield* SqlClient.SqlClient;
    for (const [index, row] of others.entries()) {
      const position = at !== -1 && index >= at ? index + 1 : index;
      if (position !== row.position) {
        const { account, item_id, service } = keyOf(row.item);
        yield* sql`UPDATE watching_own_list_items SET position = ${position}
          WHERE list_id = ${UP_NEXT} AND service = ${service} AND account = ${account} AND item_id = ${item_id}`;
      }
    }
  });

/** Puts a thing on Later or in the queue. Run inside a transaction. */
export const saveKept = ({ item: given, place, why }: Asked) =>
  Effect.gen(function* saving() {
    const { plays, rows } = yield* readBoth(given);
    const waits = stillWaits(plays);
    const mine = linesOf(given, rows);
    // As the list judges it: by everything that names the thing, not by each line's own ids.
    const keys = new Set(
      [given, ...mine.map((row) => row.item)].flatMap(keysOf)
    );
    const current = mine.find(
      (row) => row.removed === 0 && !plays.isFinished(keys, sinceOf(row))
    );
    const queue = rows.filter((row) => row.list_id === UP_NEXT && waits(row));
    const wasAt = current === undefined ? -1 : queue.indexOf(current);
    const others = queue.filter((row) => !mine.includes(row));
    const at = placeOf(place, wasAt, others.length);
    const item = withIdsOf(
      given,
      mine.map((row) => row.item)
    );
    const addedAt = current?.added_at ?? (yield* now);
    // Finished in the last day, perhaps still in its credits: that play does not end this wait.
    const again =
      current === undefined
        ? plays.isFinished(keys, { at: yield* aDayAgo })
        : current.again === 1;
    const reason = why === undefined ? reasonOf(mine) : (why ?? undefined);
    const stands: Stands = {
      addedAt,
      item,
      list: at === -1 ? LATER : UP_NEXT,
      place: at === -1 ? undefined : at + 1,
      why: reason,
    };
    const isUnchanged =
      current !== undefined &&
      mine.length === 1 &&
      wasAt === at &&
      (current.why ?? undefined) === reason &&
      JSON.stringify(current.item) === JSON.stringify(item);
    if (isUnchanged) {
      return { change: "unchanged" as const, stands };
    }
    yield* clear(mine);
    yield* write({
      addedAt,
      again,
      item,
      list: stands.list,
      position: at === -1 ? laterPosition(addedAt) : at,
      removed: false,
      why: reason,
    });
    yield* closeUp(others, at);
    return {
      change: current === undefined ? ("saved" as const) : ("changed" as const),
      stands,
    };
  });

/** Puts a line back on its list; one that waits there stays as it is. Run inside a transaction. */
export const putBack = (item: Item, list: string) =>
  Effect.gen(function* puttingBack() {
    const { plays, rows } = yield* readBoth();
    const isThere = linesOf(item, rows).some(
      (row) => row.list_id === list && stillWaits(plays)(row)
    );
    if (!isThere) {
      const place = list === UP_NEXT ? Number.MAX_SAFE_INTEGER : null;
      yield* saveKept({ item, place });
    }
  });

/** Takes a thing off both; answers whether it waited here. Run inside a transaction. */
export const removeKept = (given: Item) =>
  Effect.gen(function* removing() {
    const { plays, rows } = yield* readBoth();
    const mine = linesOf(given, rows);
    const item = withIdsOf(
      given,
      mine.map((row) => row.item)
    );
    const addedAt = yield* now;
    yield* clear(mine);
    yield* write({
      addedAt,
      again: false,
      item,
      list: LATER,
      position: laterPosition(addedAt),
      removed: true,
      why: reasonOf(mine),
    });
    return mine.some(stillWaits(plays));
  });
