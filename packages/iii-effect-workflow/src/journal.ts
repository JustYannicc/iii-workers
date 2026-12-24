// The journal a workflow run is replayed from: the five operations any store must offer, and the
// default over iii's `state` worker, each call bounded in time, retried, and flushed to disk.
import { Effect, Option, Schema } from "effect";
import type { Duration } from "effect";
import type { CallFailed } from "iii-effect/contract";

import type { Slot, Table } from "./records.ts";
import { stateAccess } from "./state-access.ts";

export type { Slot, Table } from "./records.ts";

/**
 * The five operations a workflow journal offers. A failure of any operation is a `CallFailed`
 * the journal's own retries could not absorb; a journal over another store reports its failures
 * as `CallFailed` with a code of its own.
 */
export interface Journal {
  /** The record at `slot`, decoded with the table's codec; `None` when there is none. */
  readonly get: <A>(
    table: Table<A>,
    slot: Slot
  ) => Effect.Effect<Option.Option<A>, CallFailed>;
  /**
   * Write if absent, atomically. `None` when this call wrote it, else the record that was there
   * first. After a retry, a stored record equal to `value` counts as this call's own write.
   */
  readonly create: <A>(
    table: Table<A>,
    slot: Slot,
    value: A
  ) => Effect.Effect<Option.Option<A>, CallFailed>;
  /**
   * Replace `expected` with `value`, atomically; false when the stored record is something else.
   * After a retry, also true when it is `value` already: the retry found its own write.
   */
  readonly swap: <A>(
    table: Table<A>,
    slot: Slot,
    expected: A,
    value: A
  ) => Effect.Effect<boolean, CallFailed>;
  readonly remove: (slot: Slot) => Effect.Effect<void, CallFailed>;
  /** Every record in `scope` (the attention scope, or one execution's) that decodes as the table's kind. */
  readonly list: <A>(
    table: Table<A>,
    scope: string
  ) => Effect.Effect<readonly A[], CallFailed>;
}

/**
 * Where the engine's records are and whose they are, handed to a journal constructor: the
 * engine's base scope and the worker's name.
 */
export interface JournalContext {
  readonly base: string;
  readonly worker: string;
}

/** How the state journal behaves. */
export interface StateJournalOptions extends JournalContext {
  /** How long one journal call keeps retrying before the step gives up. */
  readonly retryFor: Duration.Input;
  /** How long one attempt waits for the state worker. */
  readonly timeout: Duration.Input;
  /** Have the state worker write to disk after every journal write. */
  readonly flush: boolean;
}

const encode = <A>(table: Table<A>, value: A) =>
  Effect.orDie(Schema.encodeEffect(table.codec)(value));
const decode = <A>(table: Table<A>, value: unknown) =>
  Effect.orDie(Schema.decodeUnknownEffect(table.codec)(value));

// JSON with object keys sorted, so two records compare as the state worker compares them.
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, child: unknown) =>
    typeof child === "object" && child !== null && !Array.isArray(child)
      ? Object.fromEntries(
          Object.entries(child).toSorted(([a], [b]) => a.localeCompare(b))
        )
      : child
  );
const sameJson = (stored: unknown, sent: unknown) =>
  stored !== null &&
  stored !== undefined &&
  canonical(stored) === canonical(sent);
// Only a retried write can find its own earlier attempt stored: then a record equal to the one
// sent is ours. On a first attempt an equal record is another writer's (a completion delivered
// twice), and reading it as ours would wake, interrupt or count twice.
const ownWrite = (retried: boolean, stored: unknown, sent: unknown) =>
  retried && sameJson(stored, sent);

/** With flush on, state privately reserves each journal scope on first use. */
export const makeStateJournal = (options: StateJournalOptions) =>
  Effect.gen(function* buildJournal() {
    const state = yield* stateAccess(options);
    const read = <A>(table: Table<A>, slot: Slot) =>
      Effect.gen(function* readRecord() {
        const stored = yield* state.get(slot);
        return stored === null || stored === undefined
          ? Option.none<A>()
          : Option.some(yield* decode(table, stored));
      });
    // What a compare-and-set that did not swap found.
    const found = (slot: Slot, current: unknown) =>
      current === undefined ? state.get(slot) : Effect.succeed(current);
    const journal: Journal = {
      create: (table, slot, value) =>
        Effect.gen(function* createRecord() {
          const sent = yield* encode(table, value);
          const { answer, retried } = yield* state.write({
            ...slot,
            value: sent,
          });
          if (answer.swapped) {
            return Option.none();
          }
          const stored = yield* found(slot, answer.current ?? undefined);
          return stored === null ||
            stored === undefined ||
            ownWrite(retried, stored, sent)
            ? Option.none()
            : Option.some(yield* decode(table, stored));
        }),
      get: read,
      list: (table, scope) =>
        state
          .list(scope)
          .pipe(
            Effect.map((values) =>
              values.flatMap((value) =>
                Option.toArray(Schema.decodeUnknownOption(table.codec)(value))
              )
            )
          ),
      remove: state.remove,
      swap: (table, slot, expected, value) =>
        Effect.gen(function* swapRecord() {
          const sent = yield* encode(table, value);
          const { answer, retried } = yield* state.write({
            ...slot,
            expected: yield* encode(table, expected),
            value: sent,
          });
          if (answer.swapped || !retried) {
            return answer.swapped;
          }
          return ownWrite(retried, yield* found(slot, answer.current), sent);
        }),
    };
    return journal;
  });
