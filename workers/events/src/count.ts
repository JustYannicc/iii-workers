// Counting what a search would find, and grouping it by a field: "how many failures today",
// "which function fails most". The same walk as a search, keeping counts where a search keeps
// events; with no conditions and no window the counts the recorder keeps answer at once.
import type { DatabaseSync } from "node:sqlite";

import { Clock, Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { historyOf, questionOf, windowOf } from "./ask.ts";
import { count } from "./contracts.ts";
import { cursorOf } from "./cursor.ts";
import { idAt, numberOf, spanOf } from "./db.ts";
import { elapsedMs, hinting, within } from "./drive.ts";
import { MAX_VALUE_CHARS } from "./facts.ts";
import type { Value } from "./facts.ts";
import { equalTo } from "./match.ts";
import type { Condition } from "./match.ts";
import { fieldsOf } from "./plan.ts";
import type { Walked } from "./search.ts";
import { reading, Store } from "./store.ts";
import { iso } from "./when.ts";

// The most groups one answer lists; the rest are counted, not listed.
const MAX_GROUPS = 50;

interface Tally extends Walked {
  readonly events: number;
  readonly groups: ReadonlyMap<Value, number>;
}

/** The groups, largest first, and how many more there are than are listed. */
const listed = (groups: ReadonlyMap<Value, number>) => {
  const sorted = [...groups]
    .map(([value, events]) => ({ events, value }))
    // Largest first; equal counts in the order of their values, so the answer is the same twice.
    .toSorted(
      (a, b) =>
        b.events - a.events || (String(a.value) < String(b.value) ? -1 : 1)
    );
  return {
    groups: sorted.slice(0, MAX_GROUPS),
    otherGroups: Math.max(0, sorted.length - MAX_GROUPS),
  };
};

/**
 * Everything stored, by a field whose values the recorder counts: answered from those counts,
 * with no event read. `undefined` when the field has too many values for that, or none.
 */
const keptCount = (db: DatabaseSync, by: string | undefined) => {
  const span = spanOf(db);
  const all = {
    countedBackTo: iso(span.oldest ?? 0),
    events: span.events,
  };
  if (by === undefined) {
    return all;
  }
  const field = fieldsOf(db).get(by);
  const counted = field !== undefined && !field.many;
  const groups = new Map<Value, number>();
  for (const row of counted
    ? db.prepare("SELECT value, events FROM tops WHERE field = ?").all(field.id)
    : []) {
    if (typeof row.value === "string" || typeof row.value === "number") {
      groups.set(row.value, numberOf(row, "events"));
    }
  }
  return counted ? { ...all, ...listed(groups) } : undefined;
};

/**
 * How many events hold one value in one field, counted in the index with no event read. Only for
 * a value short enough to be stored whole: a longer one is found by its beginning and has to be
 * checked against each event.
 */
const indexCount = (
  db: DatabaseSync,
  condition: Condition,
  low: number,
  high: number
): number | undefined => {
  if (
    condition.kind !== "equals" ||
    condition.field === undefined ||
    String(condition.value).length >= MAX_VALUE_CHARS
  ) {
    return undefined;
  }
  const field = fieldsOf(db).get(condition.field);
  if (field === undefined) {
    return 0;
  }
  const values = equalTo(condition.value);
  const row = db
    .prepare(
      `SELECT count(DISTINCT event) AS n FROM facts WHERE field = ? AND value IN (${values.map(() => "?").join(", ")}) AND event >= ? AND event < ?`
    )
    .get(field.id, ...values, low, high);
  return numberOf(row, "n");
};

/**
 * A count the store can give without reading an event, or `undefined` when it cannot: everything
 * stored (grouped by a field whose values the recorder counts), or one value of one field in a
 * time window, not grouped. An index count of nothing is left to the walk, which adds hints.
 */
const directCount = (
  db: DatabaseSync,
  asked: {
    readonly by: string | undefined;
    readonly conditions: readonly Condition[];
    readonly from: number | undefined;
    readonly to: number | undefined;
  }
) => {
  const { by, conditions, from, to } = asked;
  const [only] = conditions;
  if (only === undefined) {
    return from === undefined && to === undefined
      ? keptCount(db, by)
      : undefined;
  }
  const events =
    conditions.length > 1 || by !== undefined
      ? undefined
      : indexCount(
          db,
          only,
          from === undefined ? 0 : idAt(from),
          to === undefined ? Number.MAX_SAFE_INTEGER : idAt(to)
        );
  if (events === undefined || events === 0) {
    return;
  }
  const { oldest } = spanOf(db);
  return {
    countedBackTo: iso(Math.max(from ?? 0, oldest ?? 0)),
    events,
    ...historyOf(from, oldest),
  };
};

export const countLive = implement(count, (input) =>
  Effect.gen(function* countHandler() {
    const log = yield* EvlogLogger;
    const started = performance.now();
    log.set({
      count: {
        by: input.by,
        from: input.from,
        to: input.to,
        where: (input.where ?? []).slice(0, 20),
      },
    });
    const { before, conditions, from, mark, to } = yield* questionOf(
      input,
      yield* Clock.currentTimeMillis
    );
    const { by } = input;
    const took = () => elapsedMs(started);
    const { db } = yield* (yield* Store).open;

    // What the store answers without reading an event, when it can.
    const direct =
      before === undefined
        ? yield* reading(() => directCount(db, { by, conditions, from, to }))
        : undefined;
    if (direct !== undefined) {
      log.set({ count: { direct: true, events: direct.events } });
      return { ...direct, tookMs: took(), ...windowOf(from, to) };
    }

    const tally: Tally = yield* within(function* counting(search, expired) {
      const groups = new Map<Value, number>();
      let events = 0;
      const walked = yield* search.walk(
        { before, conditions, from, to },
        expired,
        (_hit, facts) => {
          events += 1;
          if (by !== undefined) {
            // An event counts once for each value it holds of the field: once per list item.
            for (const { field, value } of facts) {
              if (field === by) {
                groups.set(value, (groups.get(value) ?? 0) + 1);
              }
            }
          }
          return false;
        }
      );
      return { ...walked, events, groups };
    });
    // Nothing matched, or nothing to group by: say what in the question may be why.
    const grouped: readonly Condition[] =
      by !== undefined && tally.groups.size === 0
        ? [{ exists: true, field: by, kind: "exists" }]
        : [];
    const doubted = [...(tally.events === 0 ? conditions : []), ...grouped];
    const hints =
      before === undefined && (tally.events === 0 || grouped.length > 0)
        ? yield* hinting(doubted, { from, to })
        : [];
    log.set({
      count: { events: tally.events, stopped: tally.stopped, tookMs: took() },
    });
    return {
      ...historyOf(from, tally.retained),
      countedBackTo: iso(tally.reached),
      events: tally.events,
      tookMs: took(),
      ...(by === undefined ? {} : listed(tally.groups)),
      ...(hints.length === 0 ? {} : { hints }),
      ...(tally.next === undefined
        ? {}
        : { next: cursorOf(tally.next, mark), stopped: "time" as const }),
      ...windowOf(from, to),
    };
  })
);
