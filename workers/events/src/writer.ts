// Writing the store: events in, the oldest out. Everything a batch changes is one transaction, so
// the facts, the counts and the events always agree.
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  fileBytes,
  idAt,
  numberOf,
  pageBytes,
  SLOTS,
  spanOf,
  textOf,
  usedBytes,
} from "./db.ts";
import type { Span } from "./db.ts";
import { factsOf, parseObject } from "./facts.ts";
import type { Value } from "./facts.ts";

/** A wide event ready to store. */
export interface Incoming {
  /** When it happened, Unix milliseconds. */
  readonly time: number;
  /** The record's body as the engine delivered it: what tells one event from another. */
  readonly raw: string;
  /** The event as it is kept, after the never-stored fields were taken out. */
  readonly event: Record<string, unknown>;
}

// A field with more distinct values than this is an identifier, not a category: its values are
// no longer counted, and events::fields shows one recent value of it instead.
export const MAX_COUNTED_VALUES = 500;

interface FieldState {
  readonly id: number;
  many: boolean;
  /**
   * Distinct values counted so far (an upper bound once events have been removed); `undefined`
   * until it is read from the store.
   */
  distinct: number | undefined;
}

interface FieldDelta {
  facts: number;
  numbers: number;
  latest: number;
  sample: Value | undefined;
}

/** 52 bits of the body's SHA-1: an integer JavaScript and SQLite both hold exactly. */
const hashOf = (raw: string): number =>
  Number.parseInt(
    createHash("sha1").update(raw).digest("hex").slice(0, 13),
    16
  );

export interface Writer {
  /** Store the events it does not hold yet. */
  readonly insert: (events: readonly Incoming[]) => {
    readonly stored: number;
    readonly duplicates: number;
  };
  /** Remove up to `max` of the oldest events, only those before `before` (Unix ms) when given. */
  readonly removeOldest: (max: number, before?: number) => number;
  /** Bytes the events and their index take. */
  readonly used: () => number;
  readonly span: () => Span;
  /** Bytes of the file that hold nothing any more: freed by removals, not yet reused. */
  readonly spare: () => number;
  /** Hand up to `bytes` of that spare space back to the disk. */
  readonly release: (bytes: number) => void;
  readonly close: () => void;
}

export const makeWriter = (db: DatabaseSync): Writer => {
  const slotsOf = db.prepare(
    "SELECT id, hash FROM events WHERE id BETWEEN ? AND ?"
  );
  const addEvent = db.prepare(
    "INSERT INTO events (id, hash, body) VALUES (?, ?, ?)"
  );
  const addField = db.prepare(
    "INSERT INTO fields (path) VALUES (?) RETURNING id"
  );
  const addFact = db.prepare(
    "INSERT OR IGNORE INTO facts (field, value, event) VALUES (?, ?, ?)"
  );
  const dropFact = db.prepare(
    "DELETE FROM facts WHERE field = ? AND value = ? AND event = ?"
  );
  const countValue = db.prepare(
    "INSERT INTO tops (field, value, events) VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET events = events + 1 RETURNING events"
  );
  const uncountValue = db.prepare(
    "UPDATE tops SET events = events - 1 WHERE field = ? AND value = ?"
  );
  const forgetValues = db.prepare("DELETE FROM tops WHERE field = ?");
  const updateField = db.prepare(
    "UPDATE fields SET facts = facts + ?, numbers = numbers + ?, many = ?, latest = max(latest, ?), sample = coalesce(?, sample) WHERE id = ?"
  );
  const oldest = db.prepare(
    "SELECT id, body FROM events WHERE id < ? ORDER BY id LIMIT ?"
  );
  const dropEvent = db.prepare("DELETE FROM events WHERE id = ?");
  const counted = db.prepare("SELECT count(*) AS n FROM tops WHERE field = ?");
  const addToCount = db.prepare(
    "UPDATE meta SET value = value + ? WHERE key = 'events'"
  );

  const fields = new Map<string, FieldState>();
  /** The cache of fields as the store holds them: at start, and after a batch that failed. */
  const loadFields = () => {
    fields.clear();
    for (const row of db.prepare("SELECT id, path, many FROM fields").all()) {
      fields.set(textOf(row, "path"), {
        distinct: undefined,
        id: numberOf(row, "id"),
        many: numberOf(row, "many") === 1,
      });
    }
  };
  loadFields();
  const deltas = new Map<FieldState, FieldDelta>();

  const fieldOf = (path: string): FieldState => {
    const known = fields.get(path);
    if (known !== undefined) {
      return known;
    }
    const state: FieldState = {
      distinct: 0,
      id: numberOf(addField.get(path), "id"),
      many: false,
    };
    fields.set(path, state);
    return state;
  };

  const deltaOf = (field: FieldState): FieldDelta => {
    const known = deltas.get(field);
    if (known !== undefined) {
      return known;
    }
    const delta: FieldDelta = {
      facts: 0,
      latest: 0,
      numbers: 0,
      sample: undefined,
    };
    deltas.set(field, delta);
    return delta;
  };

  const count = (field: FieldState, value: Value) => {
    if (field.many) {
      return;
    }
    const before = field.distinct ?? numberOf(counted.get(field.id), "n");
    const isNew = numberOf(countValue.get(field.id, value), "events") === 1;
    field.distinct = before + (isNew ? 1 : 0);
    if (field.distinct > MAX_COUNTED_VALUES) {
      field.many = true;
      forgetValues.run(field.id);
    }
  };

  /**
   * A free id in the event's millisecond, or `undefined` when the store already holds it. A full
   * millisecond spills into the next. (A duplicate of an event that spilled is recognised while
   * the millisecond it spilled from is still full: more than 1024 events in one is not a load
   * the worker is built for.)
   */
  const place = (time: number, hash: number): number | undefined => {
    for (let at = Math.floor(time); ; at += 1) {
      const first = idAt(at);
      const taken = slotsOf.all(first, first + SLOTS - 1);
      if (taken.some((row) => numberOf(row, "hash") === hash)) {
        return undefined;
      }
      if (taken.length < SLOTS) {
        // After the newest of this millisecond while there is room there (they stay in the
        // order they arrived), else in a gap that removing older ones left.
        const used = new Set(taken.map((row) => numberOf(row, "id")));
        let free = Math.max(first - 1, ...used) + 1;
        if (free >= first + SLOTS) {
          free = first;
          while (used.has(free)) {
            free += 1;
          }
        }
        return free;
      }
    }
  };

  const store = ({ event, raw, time }: Incoming): boolean => {
    const hash = hashOf(raw);
    const id = place(time, hash);
    if (id === undefined) {
      return false;
    }
    addEvent.run(id, hash, JSON.stringify(event));
    for (const { field: path, value } of factsOf(event)) {
      const field = fieldOf(path);
      addFact.run(field.id, value, id);
      count(field, value);
      const delta = deltaOf(field);
      delta.facts += 1;
      delta.numbers += typeof value === "number" ? 1 : 0;
      if (id >= delta.latest) {
        delta.latest = id;
        delta.sample = value;
      }
    }
    return true;
  };

  const remove = (id: number, body: string) => {
    // A body that cannot be read any more goes without its facts being looked for.
    const event = parseObject(body);
    if (event !== undefined) {
      for (const { field: path, value } of factsOf(event)) {
        const field = fields.get(path);
        // Only a fact that was stored is uncounted.
        if (
          field !== undefined &&
          dropFact.run(field.id, value, id).changes === 1
        ) {
          if (!field.many) {
            uncountValue.run(field.id, value);
          }
          const delta = deltaOf(field);
          delta.facts -= 1;
          delta.numbers -= typeof value === "number" ? 1 : 0;
        }
      }
    }
    dropEvent.run(id);
  };

  // The counts each touched field gained or lost, written once per batch; a field nothing is
  // stored under any more is forgotten, so it leaves events::fields.
  const settle = () => {
    for (const [field, delta] of deltas) {
      updateField.run(
        delta.facts,
        delta.numbers,
        field.many ? 1 : 0,
        delta.latest,
        delta.sample ?? null,
        field.id
      );
    }
    deltas.clear();
    db.exec("DELETE FROM tops WHERE events <= 0");
    for (const row of db
      .prepare("DELETE FROM fields WHERE facts <= 0 RETURNING path")
      .all()) {
      fields.delete(textOf(row, "path"));
    }
  };

  const inTransaction = <A>(work: () => A): A => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      settle();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      // What the failed batch taught the cache is not in the store: read it again.
      deltas.clear();
      loadFields();
      throw error;
    }
  };

  return {
    close: () => {
      db.close();
    },
    insert: (events) =>
      inTransaction(() => {
        let stored = 0;
        for (const event of events) {
          stored += store(event) ? 1 : 0;
        }
        addToCount.run(stored);
        return { duplicates: events.length - stored, stored };
      }),
    release: (bytes) => {
      db.exec(
        `PRAGMA incremental_vacuum(${Math.max(1, Math.floor(bytes / pageBytes(db)))})`
      );
    },
    removeOldest: (max, before) =>
      inTransaction(() => {
        const rows = oldest.all(
          before === undefined ? Number.MAX_SAFE_INTEGER : idAt(before),
          max
        );
        for (const row of rows) {
          remove(numberOf(row, "id"), textOf(row, "body"));
        }
        addToCount.run(-rows.length);
        return rows.length;
      }),
    span: () => spanOf(db),
    spare: () => fileBytes(db) - usedBytes(db),
    used: () => usedBytes(db),
  };
};
