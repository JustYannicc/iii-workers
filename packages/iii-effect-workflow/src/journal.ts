// The journal a workflow run is replayed from: the five operations any store must offer, and the
// default over iii's `state` worker, each call bounded in time, retried, and flushed to disk.
import { Clock, Effect, Option, Schedule, Schema } from "effect";
import type { Duration } from "effect";
import { call, defineFunction } from "iii-effect";
import type { CallFailed, FunctionSpec, IIIWorker } from "iii-effect";
import { stateGet, stateList, stateSwap, stateTake } from "iii-effect/state";

import type { Slot, Table } from "./records.ts";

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
  /** Every record in `scope` (only ever the attention scope) that decodes as the table's kind. */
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

const claimNamespace = defineFunction({
  description: "Reserve a private state namespace for the calling worker.",
  id: "state::claim-namespace",
  input: Schema.Struct({
    functions_prefix: Schema.String,
    scopes: Schema.Array(Schema.String),
  }),
  output: Schema.Unknown,
});

// Registered by the state worker for the claiming worker. With `durable` it writes every dirty
// scope to disk before it answers, whatever it compared: the one synchronous flush iii has.
const flushAccessor = (worker: string) =>
  defineFunction({
    description: "Compare-and-set in the worker's private state namespace.",
    id: `${worker}::state::compare-and-set`,
    input: Schema.Struct({
      durable: Schema.Boolean,
      key: Schema.String,
      scope: Schema.String,
      value: Schema.Unknown,
    }),
    output: Schema.Unknown,
  });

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

/**
 * The journal over iii's `state` contracts. With `flush` it first claims the private scope
 * `<base>.flush`, which iii's API cannot undo.
 */
export const makeStateJournal = (options: StateJournalOptions) =>
  Effect.gen(function* buildJournal() {
    const worker = yield* Effect.context<IIIWorker>();
    // Capped backoff, bounded in time: a state worker restart takes about a second, an engine
    // restart about ten. Each attempt has its own timeout, so a call made while the connection
    // is down fails and is retried here instead of waiting out the SDK's default.
    const retry = Schedule.min([
      Schedule.exponential("100 millis", 2),
      Schedule.spaced("5 seconds"),
    ]).pipe(Schedule.upTo({ duration: options.retryFor }));
    const send = <I, O>(spec: FunctionSpec<I, O, never>, input: I) =>
      call(spec, input, { timeout: options.timeout }).pipe(
        Effect.retry(retry),
        Effect.provide(worker)
      );
    // A write's answer, and whether an earlier attempt of it may have landed unanswered.
    const sendWrite = <I, O>(spec: FunctionSpec<I, O, never>, input: I) =>
      Effect.suspend(() => {
        const attempts = { made: 0 };
        return Effect.suspend(() => {
          attempts.made += 1;
          return call(spec, input, { timeout: options.timeout });
        }).pipe(
          Effect.retry(retry),
          Effect.provide(worker),
          Effect.map((answer) => ({ answer, retried: attempts.made > 1 }))
        );
      });
    const flushScope = `${options.base}.flush`;
    if (options.flush) {
      yield* send(claimNamespace, {
        functions_prefix: options.worker,
        scopes: [flushScope],
      });
    }
    const accessor = flushAccessor(options.worker);
    const flushed = Effect.gen(function* flushToDisk() {
      if (!options.flush) {
        return;
      }
      const at = yield* Clock.currentTimeMillis;
      yield* send(accessor, {
        durable: true,
        key: "flush",
        scope: flushScope,
        value: { at },
      });
    });
    const read = <A>(table: Table<A>, slot: Slot) =>
      Effect.gen(function* readRecord() {
        const stored = yield* send(stateGet, slot);
        return stored === null || stored === undefined
          ? Option.none<A>()
          : Option.some(yield* decode(table, stored));
      });
    // What a compare-and-set that did not swap found.
    const found = (slot: Slot, current: unknown) =>
      current === undefined ? send(stateGet, slot) : Effect.succeed(current);
    const journal: Journal = {
      create: (table, slot, value) =>
        Effect.gen(function* createRecord() {
          const sent = yield* encode(table, value);
          const { answer, retried } = yield* sendWrite(stateSwap, {
            ...slot,
            value: sent,
          });
          yield* flushed;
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
        send(stateList, { scope }).pipe(
          Effect.map((values) =>
            values.flatMap((value) =>
              Option.toArray(Schema.decodeUnknownOption(table.codec)(value))
            )
          )
        ),
      remove: (slot) => send(stateTake, slot).pipe(Effect.andThen(flushed)),
      swap: (table, slot, expected, value) =>
        Effect.gen(function* swapRecord() {
          const sent = yield* encode(table, value);
          const { answer, retried } = yield* sendWrite(stateSwap, {
            ...slot,
            expected: yield* encode(table, expected),
            value: sent,
          });
          yield* flushed;
          if (answer.swapped || !retried) {
            return answer.swapped;
          }
          return ownWrite(retried, yield* found(slot, answer.current), sent);
        }),
    };
    return journal;
  });
