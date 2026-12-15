// Where a flow keeps its records: one per thing in `flow.<id>` while it moves, moved to
// `flow.<id>.ended` when it ends, and one per set in `flow.<id>.sets`. Every write is a
// compare-and-set through iii-effect-workflow's state journal (timeouts, retries, lost answers,
// flush), and a record that cannot be read is reported, never a reason to stop reading the rest.
import { Effect, Option, Schema } from "effect";
import type { Journal, Table } from "iii-effect-workflow/journal";
import type { CallFailed } from "iii-effect/contract";

/** A process that holds a record for a while: running one try, sending a reminder, closing a set. */
export const LeaseRecord = Schema.Struct({
  owner: Schema.String,
  until: Schema.Finite,
});
export type Lease = typeof LeaseRecord.Type;

export const StoredRecord = Schema.Struct({
  key: Schema.String,
  /** The `version` of the flow that wrote `data`. */
  v: Schema.Int,
  stage: Schema.String,
  /** One more on every move: what makes this visit's question and keys its own. */
  visit: Schema.Int,
  data: Schema.Json,
  enteredAt: Schema.Finite,
  history: Schema.Array(
    Schema.Struct({ at: Schema.Finite, stage: Schema.String })
  ),
  /** Tries of this stage on this visit. */
  attempts: Schema.Int,
  /** Tries of this visit refused at their start, their lease written too late: not counted in `attempts`. */
  lateStarts: Schema.optionalKey(Schema.Int),
  set: Schema.optionalKey(Schema.String),
  lease: Schema.optionalKey(LeaseRecord),
  /** After a failed try: the next one not before this time. */
  retryAt: Schema.optionalKey(Schema.Finite),
  /** Its stage's gate said no; waiting for a release or a sweep. */
  parked: Schema.optionalKey(Schema.Boolean),
  /** Gave up in a work stage with no `onFail`, with why. */
  failed: Schema.optionalKey(Schema.String),
  /** This visit's question was handed to `askWith`. */
  raised: Schema.optionalKey(Schema.Boolean),
  /** A reminder is being sent, or was. */
  reminding: Schema.optionalKey(LeaseRecord),
  reminded: Schema.optionalKey(Schema.Boolean),
  endedAt: Schema.optionalKey(Schema.Finite),
  /** Why its data could not be read the last time it was tried. Cleared when it can. */
  broken: Schema.optionalKey(Schema.String),
});
export type Stored = typeof StoredRecord.Type;

export const SetRecord = Schema.Struct({
  set: Schema.String,
  /** Every member, with its data, written before any member is: a set cannot close early. */
  members: Schema.Array(
    Schema.Struct({ data: Schema.Json, key: Schema.String })
  ),
  state: Schema.Literals(["starting", "open", "closed"]),
  /** Members that have ended or failed. */
  ended: Schema.Array(Schema.String),
  closing: Schema.optionalKey(LeaseRecord),
  attempts: Schema.Int,
  retryAt: Schema.optionalKey(Schema.Finite),
  startedAt: Schema.Finite,
  closedAt: Schema.optionalKey(Schema.Finite),
});
export type SetRow = typeof SetRecord.Type;

const records: Table<Stored> = { codec: Schema.toCodecJson(StoredRecord) };
const sets: Table<SetRow> = { codec: Schema.toCodecJson(SetRecord) };
/** Anything, as stored: so one record that does not decode cannot hide the others. */
const raw: Table<Schema.Json> = { codec: Schema.toCodecJson(Schema.Json) };

const decodeStored = Schema.decodeUnknownResult(StoredRecord);

/** What listing a scope found: the records that read, and the keys of those that did not. */
export interface Listed {
  readonly records: readonly Stored[];
  readonly unreadable: readonly string[];
}

const keyOf = (value: unknown) =>
  typeof value === "object" &&
  value !== null &&
  "key" in value &&
  typeof value.key === "string"
    ? value.key
    : "(no key)";

const at = (scope: string, key: string) => ({ key, scope });

export const makeStore = (journal: Journal, base: string) => {
  const live = base;
  const ended = `${base}.ended`;
  const setScope = `${base}.sets`;
  const meta = `${base}.meta`;

  /** The record, wherever it is now: moving, or ended. */
  const get = (key: string) =>
    Effect.gen(function* getRecord() {
      const moving = yield* journal.get(records, at(live, key));
      return Option.isSome(moving)
        ? moving
        : yield* journal.get(records, at(ended, key));
    });

  /**
   * Change the moving record at `key` if `check` holds, reading again when someone else moved
   * it first; the record written, or none when `check` failed or there was no record.
   */
  const update = (
    key: string,
    check: (record: Stored) => boolean,
    change: (record: Stored) => Stored
  ): Effect.Effect<Option.Option<Stored>, CallFailed> =>
    Effect.gen(function* updateRecord() {
      for (let round = 0; round < 16; round += 1) {
        const found = yield* journal.get(records, at(live, key));
        if (Option.isNone(found) || !check(found.value)) {
          return Option.none();
        }
        const next = change(found.value);
        if (yield* journal.swap(records, at(live, key), found.value, next)) {
          return Option.some(next);
        }
      }
      // Never silent: the record kept changing under every try, and this change was not made.
      yield* Effect.logWarning(
        `gave up changing the record ${key} after 16 tries, others writing it each time`
      );
      return Option.none();
    });

  const list = (scope: string) =>
    Effect.gen(function* listRecords() {
      const values = yield* journal.list(raw, scope);
      const read: Stored[] = [];
      const unreadable: string[] = [];
      for (const value of values) {
        const decoded = decodeStored(value);
        if (decoded._tag === "Success") {
          read.push(decoded.success);
        } else {
          unreadable.push(keyOf(value));
        }
      }
      return { records: read, unreadable } satisfies Listed;
    });

  return {
    /** Write a new record; false when one with this key exists, moving or ended. */
    create: (record: Stored) =>
      Effect.gen(function* createRecord() {
        if (
          Option.isSome(
            yield* journal.create(records, at(live, record.key), record)
          )
        ) {
          return false;
        }
        // Written first, checked after: a record with this key that ended meanwhile (its end
        // writes the ended scope before it leaves the moving one) wins, and this one goes.
        if (Option.isSome(yield* journal.get(records, at(ended, record.key)))) {
          yield* journal.remove(at(live, record.key));
          return false;
        }
        return true;
      }),
    get,
    update,
    listMoving: list(live),
    listEnded: list(ended),
    /** Move an ended record out of the moving scope. Safe to repeat. */
    retire: (record: Stored) =>
      journal
        .create(records, at(ended, record.key), record)
        .pipe(Effect.andThen(journal.remove(at(live, record.key)))),
    removeEnded: (key: string) => journal.remove(at(ended, key)),
    /** Remove a record from both scopes: a closed set's member, whether it ended or gave up. */
    removeEverywhere: (key: string) =>
      journal
        .remove(at(live, key))
        .pipe(Effect.andThen(journal.remove(at(ended, key)))),
    getSet: (set: string) => journal.get(sets, at(setScope, set)),
    createSet: (row: SetRow) =>
      journal.create(sets, at(setScope, row.set), row),
    swapSet: (expected: SetRow, next: SetRow) =>
      journal.swap(sets, at(setScope, expected.set), expected, next),
    listSets: journal.list(sets, setScope),
    removeSet: (set: string) => journal.remove(at(setScope, set)),
    /** The catch-up's cursor. */
    cursor: journal
      .get(raw, at(meta, "cursor"))
      .pipe(
        Effect.map(
          Option.flatMap((value) =>
            typeof value === "string" ? Option.some(value) : Option.none()
          )
        )
      ),
    moveCursor: (from: Option.Option<string>, to: string) =>
      Option.isNone(from)
        ? journal
            .create(raw, at(meta, "cursor"), to)
            .pipe(Effect.map(Option.isNone))
        : journal.swap(raw, at(meta, "cursor"), from.value, to),
  };
};

export type Store = ReturnType<typeof makeStore>;
