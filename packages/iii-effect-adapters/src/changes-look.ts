// One key's look for changes(): read the key's two records, ask the service what changed since
// its cursor, raise each due change through the engine, and move the cursor once nothing behind it
// is due. A try is claimed by compare-and-set immediately before that event's raise: one claim per
// raise, so a look stopped part way leaves at most the one raise in flight counted, and two copies
// looking at once cannot both claim from the same record. A raise that fails leaves that change due
// and the look goes on to the next one: order across changes is not promised.
import { randomUUID } from "node:crypto";

import { Effect, Option, Schema } from "effect";
import { call, EvlogLogger, neverLanded, raise } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { stateGet, stateSwap } from "iii-effect/state";

import {
  keptFor,
  readDue,
  readPlace,
  withDone,
  withGivenUp,
  withTries,
} from "./changes-record.ts";
import type { Due, Place } from "./changes-record.ts";
import { PollFailed } from "./changes-shapes.ts";
import type {
  Change,
  LookOutput,
  Poll,
  ProblemCode,
} from "./changes-shapes.ts";

/** What a look needs from changes(). */
export interface LookDeps<C extends Change, R, RE> {
  readonly event: FunctionSpec<C, C, never>;
  readonly route: (change: C) => FunctionSpec<C, C, never>;
  /** The record's key for the key "", and the prefix of the others'. */
  readonly key: string;
  readonly scope: string;
  /** Whether to look now: something observes, or the worker looks regardless. */
  readonly due: Effect.Effect<boolean, never, IIIWorker>;
  readonly attempts: Effect.Effect<number, never, RE>;
  readonly dueLimit: Effect.Effect<number, never, RE>;
  readonly raisesPerLook: Effect.Effect<number, never, RE>;
  readonly poll: (
    cursor: string | undefined,
    key: string
  ) => Effect.Effect<Poll<C>, PollFailed, R>;
}

/** Where key `at`'s cursor is kept; its due list is beside it, at `<that>#due`. */
export const recordKeyOf = (key: string, at: string) =>
  at === "" ? key : `${key}/${at}`;
export const dueKeyOf = (recordKey: string) => `${recordKey}#due`;

// What `state::get` answered, as JSON: null when nothing is stored.
const asJson = Schema.decodeUnknownOption(Schema.Json);

/** A stored record decoded: `some(undefined)` when nothing is stored, none when it cannot be read. */
const recordIn = <A>(
  stored: Option.Option<Schema.Json>,
  decode: (json: Schema.Json) => Option.Option<A>
): Option.Option<A | undefined> =>
  stored.pipe(
    Option.flatMap((json): Option.Option<A | undefined> =>
      json === null ? Option.some(undefined) : decode(json)
    )
  );

/**
 * How many changes are pending in `due`: taken onto it (tried, or refused and given back) and
 * neither raised nor given up on yet. `dueLimit` bounds this; what was raised while the cursor is
 * held is bounded by what one poll answers.
 */
const pendingIn = (due: Due) => {
  const settled = new Set([...(due.done ?? []), ...(due.gave_up ?? [])]);
  return Object.keys(due.attempts ?? {}).filter((id) => !settled.has(id))
    .length;
};

/** What a look's raises came to. */
interface Raised {
  // The due list as it should be kept.
  readonly due: Due;
  readonly failed: readonly { readonly id: string; readonly landed: boolean }[];
  readonly gaveUp: readonly string[];
  // Raises were left for the next look (`raisesPerLook`).
  readonly more: boolean;
  // `dueLimit` changes were pending, so no new change was taken onto the due list.
  readonly full: boolean;
  // Another copy wrote the due list first: the look stopped.
  readonly overtaken: boolean;
  readonly raised: readonly string[];
}

/** What a look says, gathered as it goes. */
interface Report {
  readonly codes: ProblemCode[];
  readonly own: string[];
  readonly given: string[];
  readonly done: (output: LookOutput) => LookOutput;
}

/** The look of one key, as an Effect per key. */
export const lookOf = <C extends Change, R, RE>(deps: LookDeps<C, R, RE>) => {
  const { event, route, scope } = deps;

  // One raise through the engine: undefined when it was taken, else its failure, logged.
  const raiseOne = (change: C) =>
    raise(route(change), change).pipe(
      Effect.as(undefined),
      Effect.catchTag("CallFailed", (failure) =>
        Effect.gen(function* failed() {
          (yield* EvlogLogger).set({
            changes: {
              failed: {
                code: failure.code,
                event_id: change.event_id,
                reason: failure.message,
              },
            },
          });
          return failure;
        })
      )
    );

  // A record read whole, as JSON (null when nothing is stored, None when it is not JSON); the
  // state call's failure a poll's.
  const read = (key: string) =>
    call(stateGet, { key, scope }).pipe(
      Effect.map(asJson),
      Effect.mapError(
        (failure) =>
          new PollFailed({ reason: `state did not answer: ${failure.message}` })
      )
    );

  // A record written by compare-and-set from what was last seen of it; false when it was not.
  // Every write carries the record's version and one, so a record never returns to a value a
  // stalled copy read before (the due list's resting state included).
  const writer = (key: string, seen: Schema.Json, version: number) => {
    let current = seen;
    let at = version;
    return (next: Place | Due) => {
      const value = { ...next, version: at + 1 };
      return (
        current === null
          ? call(stateSwap, { key, scope, value })
          : call(stateSwap, { expected: current, key, scope, value })
      ).pipe(
        Effect.map(({ swapped }) => {
          if (swapped) {
            current = value;
            at += 1;
          }
          return swapped;
        }),
        Effect.orElseSucceed(() => false)
      );
    };
  };

  // Raises what is due, in order, each claimed immediately before its raise. A failed raise
  // leaves that change due and the look goes on; a refused one gives its try back, written over
  // this look's own claim (its token) or not at all.
  const raiseDue = (
    changes: readonly C[],
    look: {
      readonly attempts: number;
      readonly most: number;
      readonly limit: number;
      readonly due: Due;
      readonly token: string;
      readonly save: (next: Due) => Effect.Effect<boolean, never, IIIWorker>;
    }
  ) =>
    Effect.gen(function* raiseEach() {
      let { due } = look;
      const raised: string[] = [];
      const gaveUp: string[] = [];
      const failed: { readonly id: string; readonly landed: boolean }[] = [];
      let claims = 0;
      const stop = (
        more: boolean,
        overtaken: boolean,
        full: boolean
      ): Raised => ({
        due,
        failed,
        full,
        gaveUp,
        more,
        overtaken,
        raised,
      });
      for (const change of changes) {
        const id = change.event_id;
        if (
          due.done?.includes(id) === true ||
          due.gave_up?.includes(id) === true
        ) {
          continue;
        }
        const n = due.attempts?.[id] ?? 0;
        // A full due list takes no new change: it waits at the service, behind the held cursor.
        if (due.attempts?.[id] === undefined && pendingIn(due) >= look.limit) {
          return stop(false, false, true);
        }
        if (n >= look.attempts) {
          gaveUp.push(id);
          due = withGivenUp(due, id);
          continue;
        }
        if (claims >= look.most) {
          return stop(true, false, false);
        }
        due = withTries(due, id, n + 1, look.token);
        if (!(yield* look.save(due))) {
          return stop(false, true, false);
        }
        claims += 1;
        const failure = yield* raiseOne(change);
        if (failure === undefined) {
          raised.push(id);
          due = withDone(due, id);
        } else {
          const landed = !neverLanded(failure);
          failed.push({ id, landed });
          if (!landed) {
            due = withTries(due, id, n, look.token);
          }
        }
      }
      return stop(false, false, false);
    });

  // The key's two records, the due list read first. Undefined (`readable: false`) when one cannot
  // be read, or the due list is missing beside a cursor: then the look stops until a person clears
  // it, since starting again from now would raise nothing for what it held. `stale` when the due
  // list was planned from a newer cursor than this look read, which its own writes never leave: a
  // reset between the two reads, with another look starting again after it.
  const open = (at: string) =>
    Effect.gen(function* openRecords() {
      const placeKey = recordKeyOf(deps.key, at);
      const dueKey = dueKeyOf(placeKey);
      const storedDue = yield* read(dueKey);
      const storedPlace = yield* read(placeKey);
      const place = recordIn(storedPlace, readPlace);
      const owed = recordIn(storedDue, readDue);
      if (
        Option.isNone(place) ||
        Option.isNone(owed) ||
        Option.isNone(storedPlace) ||
        Option.isNone(storedDue) ||
        (place.value !== undefined && owed.value === undefined)
      ) {
        return { placeKey, readable: false as const, stale: false };
      }
      const cursorVersion = place.value?.version ?? 0;
      const plannedFrom = owed.value?.cursor_version ?? 0;
      if (place.value !== undefined && plannedFrom > cursorVersion) {
        return { placeKey, readable: false as const, stale: true };
      }
      // Every write of the due list says which cursor it was planned from.
      let from = cursorVersion;
      const writeDue = writer(
        dueKey,
        storedDue.value,
        owed.value?.version ?? 0
      );
      const writePlace = writer(placeKey, storedPlace.value, cursorVersion);
      return {
        cursor: place.value?.cursor,
        // A due list planned from an older cursor (the cursor moved and the list was not emptied
        // after it) holds only what is behind this cursor: the look starts it afresh.
        due: plannedFrom === cursorVersion ? (owed.value ?? {}) : {},
        placeKey,
        readable: true as const,
        saveDue: (next: Due) => writeDue({ ...next, cursor_version: from }),
        savePlace: (next: Place) =>
          writePlace(next).pipe(
            Effect.tap((moved) =>
              Effect.sync(() => {
                if (moved) {
                  from = cursorVersion + 1;
                }
              })
            )
          ),
        stale: false,
        startDue: (next: Due) =>
          writeDue({ ...next, cursor_version: cursorVersion + 1 }),
      };
    });

  // A starting point: what exists now is recorded and nothing is raised for it. A first look
  // writes the due list first, planned from the cursor about to be written: a crash between the two
  // leaves no cursor, and the next look starts again. A restart has a cursor and its due list
  // already, so it writes as a settled look does, the cursor first: a crash between the two leaves
  // a due list planned from an older cursor, read as empty. Either way there is never a cursor
  // without a due list, nor a due list planned from a newer cursor than the one beside it.
  const startHere = (
    found: Poll<C>,
    records: {
      readonly cursor: string | undefined;
      readonly savePlace: (
        next: Place
      ) => Effect.Effect<boolean, never, IIIWorker>;
      readonly saveDue: (next: Due) => Effect.Effect<boolean, never, IIIWorker>;
      readonly startDue: (
        next: Due
      ) => Effect.Effect<boolean, never, IIIWorker>;
    },
    report: Report
  ) =>
    Effect.gen(function* startFromNow() {
      const { restarted } = found;
      if (restarted !== undefined) {
        report.codes.push("restarted");
      }
      report.codes.push("starting_point");
      const recorded =
        records.cursor === undefined
          ? (yield* records.startDue({})) &&
            (yield* records.savePlace({ cursor: found.cursor }))
          : (yield* records.savePlace({ cursor: found.cursor })) &&
            (yield* records.saveDue({}));
      if (!recorded) {
        report.codes.push("not_recorded");
      }
      return restarted === undefined
        ? report.done({
            emitted: 0,
            more: false,
            skipped: "first poll: starting from now",
          })
        : report.done({ emitted: 0, more: found.more === true, restarted });
    });

  // After the raises: the cursor moves when nothing behind it is due, else it is held with the
  // due list kept.
  const settle = (
    found: Poll<C>,
    look: Raised,
    records: {
      readonly savePlace: (
        next: Place
      ) => Effect.Effect<boolean, never, IIIWorker>;
      readonly saveDue: (next: Due) => Effect.Effect<boolean, never, IIIWorker>;
    },
    report: Report
  ) =>
    Effect.gen(function* settleLook() {
      const log = yield* EvlogLogger;
      const emitted = look.raised.length;
      if (look.overtaken) {
        // Another copy wrote the due list since this look read it: it carries on from there.
        report.codes.push("not_recorded");
        return report.done({ emitted, more: false });
      }
      if (look.failed.length === 0 && !look.more && !look.full) {
        // Nothing behind the cursor is due: it moves on, and the due list empties.
        if (
          (yield* records.savePlace({ cursor: found.cursor })) &&
          (yield* records.saveDue({}))
        ) {
          return report.done({ emitted, more: found.more === true });
        }
        report.codes.push("not_recorded");
        log.set({ changes: { not_recorded: look.raised } });
        return report.done({ emitted, more: false });
      }
      // Held: the cursor stays, and the due list keeps what was raised, tried and given up on. A
      // write that fails is said: what it held (raised marks, a try given back) is dropped, and
      // the next look raises those again under claims of their own.
      if (!(yield* records.saveDue(keptFor(look.due, found.changes)))) {
        report.codes.push("not_recorded");
        log.set({ changes: { not_recorded: look.raised } });
      }
      const failures = new Set(
        look.failed.map(({ landed }) =>
          landed ? ("raise_failed" as const) : ("raise_refused" as const)
        )
      );
      report.codes.push(
        ...failures,
        ...(look.more ? ["more_due" as const] : [])
      );
      const waiting = pendingIn(look.due);
      log.set({ changes: { due: waiting } });
      if (look.full || waiting >= (yield* deps.dueLimit)) {
        report.codes.push("due_full");
      }
      return report.done({ emitted, more: look.more });
    });

  return (at: string) =>
    Effect.gen(function* lookOnce() {
      const log = yield* EvlogLogger;
      log.set({ changes: { event: event.id } });
      const codes: ProblemCode[] = [];
      const own: string[] = [];
      const given: string[] = [];
      const report: Report = {
        codes,
        done: (output) => {
          const coded = codes.length === 0 ? output : { ...output, codes };
          const gave =
            given.length === 0 ? coded : { ...coded, gave_up: given };
          const said = own.length === 0 ? gave : { ...gave, said: own };
          log.set({ changes: { ...said } });
          return said;
        },
        given,
        own,
      };
      if (!(yield* deps.due)) {
        return report.done({
          emitted: 0,
          more: false,
          skipped: "nobody observes",
        });
      }
      const records = yield* open(at);
      if (records.stale) {
        // A reset came between this look's two reads, and another look started again after it:
        // that one carries on. This one asks the service nothing.
        codes.push("not_recorded");
        return report.done({ emitted: 0, more: false });
      }
      if (!records.readable) {
        codes.push("record_unreadable");
        log.set({
          changes: {
            record_unreadable: `${scope}/${records.placeKey}: clear it with ${event.id}::poll::reset`,
          },
        });
        return report.done({ emitted: 0, more: false });
      }
      const found = yield* deps.poll(records.cursor, at);
      own.push(...(found.said ?? []));
      log.set({
        changes: { found: found.changes.length, more: found.more === true },
      });
      if (found.unreadable !== undefined && found.unreadable.length > 0) {
        codes.push("unreadable");
        log.set({ changes: { unreadable: [...found.unreadable] } });
      }
      if (records.cursor === undefined || found.restarted !== undefined) {
        return yield* startHere(found, records, report);
      }
      const look = yield* raiseDue(found.changes, {
        attempts: yield* deps.attempts,
        due: records.due,
        limit: yield* deps.dueLimit,
        most: yield* deps.raisesPerLook,
        save: records.saveDue,
        token: randomUUID(),
      });
      given.push(...look.gaveUp);
      if (given.length > 0) {
        codes.push("gave_up");
      }
      return yield* settle(found, look, records, report);
    });
};
