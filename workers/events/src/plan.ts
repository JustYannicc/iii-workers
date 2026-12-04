// How the index answers a condition: as runs of event ids, newest first. A condition that names
// exact values (equals; or contains and a range over a field with few values, whose values are
// all known) is a handful of index runs merged. The search lets the smallest one lead.
import type { DatabaseSync } from "node:sqlite";

import { numberOf } from "./db.ts";
import type { Value } from "./facts.ts";
import { equalTo, holds } from "./match.ts";
import type { Condition } from "./match.ts";

/** A source of candidate event ids, newest first, and how many it may propose (capped). */
export interface Source {
  readonly estimate: number;
  readonly open: () => Iterator<number>;
}

/** The fields the store knows, by path. */
export type Fields = ReadonlyMap<
  string,
  { readonly id: number; readonly many: boolean }
>;

// Past this many candidates a count stops: enough to tell a rare value from a common one.
const ESTIMATE_CAP = 1000;
// A numeric range leads only when it holds few enough values to sort.
const RANGE_CAP = 5000;

const EVENTS_OF =
  "SELECT event FROM facts WHERE field = ? AND value = ? AND event >= ? AND event < ? ORDER BY event DESC";

/**
 * Ids from several newest-first iterators as one newest-first run without repeats.
 * @yields {number} the next newest id.
 */
const merged = function* merged(
  iterators: readonly Iterator<number>[]
): Generator<number> {
  const heads = iterators.map((iterator) => iterator.next());
  try {
    while (true) {
      let newest: number | undefined;
      for (const head of heads) {
        if (
          head.done !== true &&
          (newest === undefined || head.value > newest)
        ) {
          newest = head.value;
        }
      }
      if (newest === undefined) {
        return;
      }
      yield newest;
      for (const [index, head] of heads.entries()) {
        if (head.done !== true && head.value === newest) {
          heads[index] = iterators[index]?.next() ?? head;
        }
      }
    }
  } finally {
    for (const iterator of iterators) {
      iterator.return?.();
    }
  }
};

// One statement per run: a statement that is run again ends the rows it was still giving.
const idsOf = function* idsOf(
  db: DatabaseSync,
  ...parameters: (string | number)[]
): Generator<number> {
  const rows = db.prepare(EVENTS_OF).iterate(...parameters);
  try {
    for (const row of rows) {
      yield numberOf(row, "event");
    }
  } finally {
    rows.return?.();
  }
};

// Every (field, stored value) pair that answers "equals": the named field, or every field.
const equalPairs = (
  condition: Extract<Condition, { kind: "equals" }>,
  fields: Fields
): (readonly [number, Value])[] => {
  const values = equalTo(condition.value);
  const named =
    condition.field === undefined ? undefined : fields.get(condition.field);
  const among =
    condition.field === undefined
      ? [...fields]
          .filter(([path]) => condition.fields?.test(path) ?? true)
          .map(([, field]) => field.id)
      : [named?.id].filter((id) => id !== undefined);
  return among.flatMap((id) => values.map((value) => [id, value] as const));
};

/** The fields the store knows, read fresh: the recorder adds and removes them. */
export const fieldsOf = (db: DatabaseSync): Fields => {
  const byPath = new Map<string, { id: number; many: boolean }>();
  for (const row of db.prepare("SELECT id, path, many FROM fields").all()) {
    if (typeof row.path === "string" && typeof row.id === "number") {
      byPath.set(row.path, { id: row.id, many: row.many === 1 });
    }
  }
  return byPath;
};

/** What the index can do for searches over one open store. */
export const makePlanner = (db: DatabaseSync) => {
  const estimate = db.prepare(
    "SELECT count(*) AS n FROM (SELECT 1 FROM facts WHERE field = ? AND value = ? AND event >= ? AND event < ? LIMIT ?)"
  );
  const hasFact = db.prepare(
    "SELECT 1 AS found FROM facts WHERE field = ? AND value = ? AND event = ?"
  );
  const counted = db.prepare("SELECT value FROM tops WHERE field = ?");
  const ranged = db.prepare(
    "SELECT event FROM facts WHERE field = ? AND value >= ? AND value <= ? LIMIT ?"
  );

  // Every (field, stored value) pair that could answer the condition, or `undefined` when the
  // index cannot list them: the field has too many values, or the condition names no value.
  const pairsOf = (
    condition: Condition,
    fields: Fields
  ): readonly (readonly [number, Value])[] | undefined => {
    if (condition.kind === "equals") {
      return equalPairs(condition, fields);
    }
    if (condition.kind === "exists" || condition.field === undefined) {
      return undefined;
    }
    const { field: path } = condition;
    const field = fields.get(path);
    if (field === undefined) {
      return [];
    }
    if (field.many) {
      return undefined;
    }
    // A field with few values: the values that answer are known, each found by the index.
    return counted
      .all(field.id)
      .flatMap(({ value }) =>
        (typeof value === "string" || typeof value === "number") &&
        holds(condition, [{ field: path, value }])
          ? [[field.id, value] as const]
          : []
      );
  };

  // A range over a field with many values: its events, when few enough to sort by time. The
  // bounds are numbers, so only values stored as numbers are in it.
  const rangeSource = (
    condition: Extract<Condition, { kind: "range" }>,
    fields: Fields,
    low: number,
    high: number
  ): Source | undefined => {
    const field = fields.get(condition.field);
    if (field === undefined) {
      return { estimate: 0, open: () => [].values() };
    }
    const ids = ranged
      .all(
        field.id,
        condition.min ?? -Number.MAX_VALUE,
        condition.max ?? Number.MAX_VALUE,
        RANGE_CAP + 1
      )
      .map((row) => numberOf(row, "event"));
    if (ids.length > RANGE_CAP) {
      return undefined;
    }
    const newestFirst = [...new Set(ids)]
      .filter((id) => id >= low && id < high)
      .toSorted((a, b) => b - a);
    return { estimate: newestFirst.length, open: () => newestFirst.values() };
  };

  /** The condition as a source of candidates between two ids, when the index can be one. */
  const sourceOf = (
    condition: Condition,
    fields: Fields,
    low: number,
    high: number
  ): Source | undefined => {
    const pairs = pairsOf(condition, fields);
    if (pairs === undefined) {
      return condition.kind === "range"
        ? rangeSource(condition, fields, low, high)
        : undefined;
    }
    // Only pairs the store holds lead: "any field equals" asks hundreds and keeps a few.
    const held = pairs
      .map(([field, value]) => ({
        count: numberOf(
          estimate.get(field, value, low, high, ESTIMATE_CAP),
          "n"
        ),
        field,
        value,
      }))
      .filter(({ count }) => count > 0);
    let total = 0;
    for (const { count } of held) {
      total += count;
    }
    return {
      estimate: total,
      open: () =>
        merged(
          held.map(({ field, value }) => idsOf(db, field, value, low, high))
        ),
    };
  };

  /**
   * Checks answered by the index alone, before an event is read: one per condition that names
   * one field and one value.
   */
  const quickChecks = (conditions: readonly Condition[], fields: Fields) =>
    conditions.flatMap((condition) => {
      if (condition.kind !== "equals" || condition.field === undefined) {
        return [];
      }
      const field = fields.get(condition.field)?.id;
      const values = equalTo(condition.value);
      return [
        (id: number) =>
          field !== undefined &&
          values.some((value) => hasFact.get(field, value, id) !== undefined),
      ];
    });

  return { quickChecks, sourceOf };
};
