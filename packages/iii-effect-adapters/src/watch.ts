// One chat follows one thing until it is done: serves the functions of a `defineWatch`. The worker
// says how to read the thing and what about it is news; this keeps the watches in iii's `state`,
// reads each watched thing on an interval, but only while its watch is observed, tells the chat
// once per change, and ends every watch by itself.
import { Clock, Duration, Effect, Layer, Schema } from "effect";
import { call, implement, neverLanded, raise, serve } from "iii-effect";
import type { CallFailed, EvlogLogger, IIIWorker } from "iii-effect";

import {
  WatchRefused,
  WatchUnknown,
  WatchUnreadable,
} from "./watch-contract.ts";
import type {
  StoppedBecause,
  WatchContract,
  WatchItem,
} from "./watch-contract.ts";
import { sorting, waitAfter } from "./watch-due.ts";
import { attendance } from "./watch-heard.ts";
import { askingFor, inTime, lookToStart, lookWithin } from "./watch-look.ts";
import { isDown } from "./watch-options.ts";
import type { LookFailure, WatchOptions } from "./watch-options.ts";
import { onePass, reportOf, TICK, ticking, turns } from "./watch-pass.ts";
import type { Outcome } from "./watch-pass.ts";
import {
  caughtUp,
  ended,
  failedLook,
  foundLook,
  idOf,
  LIMITS,
  newestOf,
  stepOf,
  untoldOf,
} from "./watch-record.ts";
import type { Limits, WatchRecord } from "./watch-record.ts";
import { askedForRest, resting } from "./watch-rest.ts";
import { LOST, untilWritten, watchStore } from "./watch-store.ts";
import type { Held } from "./watch-store.ts";

export type { LookFailure, WatchOptions } from "./watch-options.ts";
export { quotaPerAccount } from "./watch-rest.ts";
export type { Judge, Limits, Seen } from "./watch-record.ts";

const MIN_EVERY = Duration.seconds(30);
const LOOKS_AT_ONCE = 4;
const PASS_LIMIT = Duration.minutes(10);
const MOST_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
// How often an event that may have gone out is sent again before it is passed over.
const SENDS = 5;

/** Serves a watch's functions, and the clock behind them. */
export const watching = <
  Thing,
  Snapshot,
  E extends LookFailure,
  R = never,
  RE = never,
>(
  options: WatchOptions<Thing, Snapshot, E, R, RE>
) => {
  type Event = WatchContract<Thing, Snapshot>["onEvent"]["input"]["Type"];
  type Record = WatchRecord<Thing, Snapshot, Event>;
  interface Asked {
    readonly asked_at: number;
    readonly expires_at: string;
    readonly thing: Thing;
    readonly watch_id: string;
  }
  const { contract, look } = options;
  const { onEvent, prefix, watchLook } = contract;
  const limits: Limits = { ...LIMITS, ...options.limits };
  const store = watchStore<Thing, Snapshot, Event>(`watches/${prefix}`, {
    event: onEvent.input,
    snapshot: contract.snapshot,
    thing: contract.thing,
  });
  const thingKey = Schema.encodeSync(
    Schema.fromJsonString(Schema.toCodecJson(contract.thing))
  );
  const there = attendance(onEvent, Duration.toMillis(TICK));
  const rests = resting<Thing>(
    options.quota ?? { of: thingKey, until: new Map() }
  );
  // One look per thing at a time, from the newest look it goes on from until its own is written:
  // two that overlap would each go on from the same one, and the older answer could come last.
  const inTurn = turns();

  /** `said` with why the watch ended, once it has. */
  const because = <A extends object>(
    { stopped_because }: Record,
    said: A
  ): A & { readonly stopped_because?: StoppedBecause } =>
    stopped_because === undefined ? said : { ...said, stopped_because };

  const answer = (record: Record, untold: readonly WatchItem[]) =>
    Effect.gen(function* answerWatch() {
      const { failures, last_error } = record;
      const rest =
        record.status === "active"
          ? rests.msOf(record.thing, yield* Clock.currentTimeMillis)
          : 0;
      // Held because another thing of its account was refused: it has no error of its own.
      const wrong = last_error ?? (rest > 0 ? askedForRest(rest) : undefined);
      const health = {
        failures,
        observed: yield* there.observed(record.watch_id),
      };
      return because(record, {
        expires_at: record.expires_at,
        health: wrong === undefined ? health : { ...health, last_error: wrong },
        snapshot: record.seen.snapshot,
        status: record.status,
        thing: record.thing,
        untold,
        watch_id: record.watch_id,
      });
    });

  /** `record` with the event that tells `items`, still to be sent. */
  const owing = (record: Record, items: readonly WatchItem[]): Record => {
    const ids = record.ids + 1;
    const owed: Event = because(record, {
      event_id: idOf(record.watch_id, ids, record.seen.version),
      final_event: record.status !== "active",
      items,
      snapshot: record.seen.snapshot,
      watch_id: record.watch_id,
    });
    return { ...record, ids, owed };
  };

  const lookAt = lookWithin(prefix, look);

  const askFor = askingFor(rests);

  /** The newest look of `own` and of all watches of the thing, also of one whose chat is away. */
  const newestSeen = (key: string, own: readonly Record[] = []) =>
    store.open.pipe(
      Effect.map(({ open }) =>
        newestOf([
          ...own,
          ...open.filter((record) => thingKey(record.thing) === key),
        ])
      )
    );

  /** Starts or refreshes the watch of a thing whose account and place are known. */
  const begin = (input: Asked) =>
    Effect.gen(function* beginWatch() {
      const { asked_at, expires_at, thing, watch_id } = input;
      const key = thingKey(thing);
      const now = yield* Clock.currentTimeMillis;
      const held = yield* store.read(watch_id);
      const { record: stored } = held;
      // Also once it has ended: what it never told would be lost with its record.
      if (stored !== undefined && thingKey(stored.thing) !== key) {
        return yield* new WatchRefused({
          reason: `${watch_id} belongs to a watch of something else: choose another watch_id`,
        });
      }
      const running = stored?.status === "active" ? stored : undefined;
      const { isOther, seen } = yield* lookToStart({
        ask: (before) => askFor(thing, lookAt(thing, before)),
        before: yield* newestSeen(key, stored === undefined ? [] : [stored]),
        done: options.done,
        isRunning: running !== undefined,
      });
      const missed =
        stored === undefined
          ? { ids: now, untold: [] }
          : caughtUp(options, stored, isOther ? stored.seen : seen, now);
      // This answer tells the caller everything up to now, so nothing up to now is news later.
      const fresh: Record = {
        expires_at,
        failures: 0,
        ids: missed.ids,
        looked_at: now,
        quiet: running?.quiet ?? 0,
        revision: stored?.revision ?? 0,
        seen,
        status: "active",
        thing,
        told: seen,
        untold: [],
        watch_id,
      };
      const next =
        options.done(seen.snapshot) === undefined
          ? fresh
          : ended(fresh, "done", now);
      const untold = [...(stored?.owed?.items ?? []), ...missed.untold];
      if (untold.length > 0) {
        yield* inTime(asked_at);
      }
      if ((yield* store.write(next, held)) === undefined) {
        return LOST;
      }
      there.forget(watch_id);
      there.noteAsked(key, [watch_id], {
        failed: false,
        now,
        wait: 0,
      });
      return yield* answer(next, untold);
    });

  const start = (input: Asked) =>
    Effect.gen(function* startWatch() {
      const now = yield* Clock.currentTimeMillis;
      const until = Date.parse(input.expires_at);
      if (!(until > now && until <= now + MOST_DAYS * DAY_MS)) {
        return yield* new WatchRefused({
          // An agent often doesn't know what day it is.
          reason: `expires_at must be in the future and at most ${MOST_DAYS} days ahead; it is ${new Date(now).toISOString()} now`,
        });
      }
      // Whose wait it is hangs on the account, so that is named before the service is asked.
      const naming: Effect.Effect<Thing, LookFailure, R> =
        options.withAccount?.(input.thing) ?? Effect.succeed(input.thing);
      const named = yield* naming.pipe(
        Effect.mapError(
          (failure) => new WatchUnreadable({ reason: failure.message })
        )
      );
      const thing = yield* askFor(
        named,
        options.pin?.(named) ?? Effect.succeed(named)
      );
      return yield* inTurn(thingKey(thing), begin({ ...input, thing }));
    });

  const known = (watchId: string) =>
    Effect.gen(function* knownWatch() {
      const held = yield* store.read(watchId);
      return held.record === undefined
        ? yield* new WatchUnknown({ watch_id: watchId })
        : { held, record: held.record };
    });

  const stop = (watchId: string) =>
    Effect.gen(function* stopWatch() {
      const { held, record } = yield* known(watchId);
      if (record.status !== "active" && untoldOf(record).length === 0) {
        return yield* answer(record, []);
      }
      // Whoever stops a watch wants no more of it, also not an event still on its way.
      const { owed: _owed, ...rest } = record;
      const silent: Record = { ...rest, untold: [] };
      const next =
        record.status === "active"
          ? ended(silent, "unwatched", yield* Clock.currentTimeMillis)
          : silent;
      if ((yield* store.write(next, held)) === undefined) {
        return LOST;
      }
      there.forget(watchId);
      return yield* answer(next, []);
    });

  const everyMs = options.every.pipe(
    Effect.map((every) =>
      Duration.toMillis(
        Duration.max(Duration.fromInputUnsafe(every), MIN_EVERY)
      )
    )
  );

  const stepAt = (record: Record, now: number, isHeard: boolean) =>
    stepOf(options, record, {
      awayMs: there.awayMs(record.watch_id),
      limits,
      now,
      observed: isHeard,
    });

  /** The things to be read now, each with every watch there for it, and what else is due. */
  const sorted = sorting({
    isStepDue: (record: Record, now, isHeard) =>
      stepAt(record, now, isHeard).next !== record,
    restMs: ({ thing }, now) => rests.msOf(thing, now),
    there,
    thingKey: (record) => thingKey(record.thing),
    unobservedMs: limits.unobservedMs,
  });

  /** Sends the event a record owes, if somebody is there; it then owes nothing. */
  const send = (record: Record, held: Held<Record>) =>
    Effect.gen(function* sendOwed() {
      const { owed, ...rest } = record;
      const id = record.watch_id;
      // Asked right before the event goes out: one sent to nobody would be lost.
      if (owed === undefined || !(yield* there.observed(id))) {
        return "nothing" as const;
      }
      const failure = yield* raise(onEvent, owed).pipe(
        Effect.as(undefined),
        Effect.catch((error) => Effect.succeed(error))
      );
      // An event the engine refused went to nobody and stays owed. One that may have gone out is
      // sent again under its id, a few times.
      if (
        failure !== undefined &&
        (neverLanded(failure) || there.countSend(id) < SENDS)
      ) {
        return "failed" as const;
      }
      there.sent(id);
      yield* store.write(rest, held);
      if (record.status === "active") {
        return "told" as const;
      }
      there.forget(id);
      return "ended" as const;
    });

  /** Ends a watch that owes an event to a chat that has not been back for too long. */
  const abandon = (record: Record, held: Held<Record>) =>
    Effect.gen(function* abandonWatch() {
      const now = yield* Clock.currentTimeMillis;
      const { owed: _owed, ...rest }: Record = record;
      const next: Record = { ...rest, untold: untoldOf(record) };
      yield* store.write(
        next.status === "active" ? ended(next, "no_observer", now) : next,
        held
      );
      there.forget(record.watch_id);
      return "ended" as const;
    });

  /** What `found` (a look, or none) makes of one watch: an event, an end, or nothing. */
  const settle = (
    before: Record,
    found: ((record: Record) => Record) | undefined
  ) =>
    Effect.gen(function* settleWatch(): Effect.fn.Return<
      Outcome,
      CallFailed,
      EvlogLogger | IIIWorker
    > {
      // Read again: a call may have stopped or answered the watch while the thing was read, and
      // then what was found is old.
      const held = yield* store.read(before.watch_id);
      const { record } = held;
      if (record === undefined || record.revision !== before.revision) {
        return "nothing";
      }
      if (record.owed !== undefined) {
        return there.awayMs(record.watch_id) >= limits.unobservedMs
          ? yield* abandon(record, held)
          : yield* send(record, held);
      }
      const looked = found?.(record) ?? record;
      const isHeard = yield* there.observed(record.watch_id);
      const step = stepAt(looked, yield* Clock.currentTimeMillis, isHeard);
      const isQuiet =
        found !== undefined &&
        isHeard &&
        step.tell === undefined &&
        looked.untold.length === 0;
      // The event is written down before it goes out, so whatever happens then, the same event
      // under the same id is what is sent again.
      // A step back is no news, but what comes after it is measured from there: approved, taken
      // back and approved again is news twice.
      const quiet = isQuiet ? { ...step.next, told: looked.seen } : step.next;
      const next =
        step.tell === undefined ? quiet : owing(step.next, step.tell);
      if (next === record) {
        return "nothing";
      }
      const written = yield* store.write(next, held);
      if (written?.record === undefined) {
        return "nothing";
      }
      if (step.tell !== undefined) {
        return yield* send(written.record, written);
      }
      if (next.status === "active") {
        return "nothing";
      }
      there.forget(record.watch_id);
      return "ended";
    });

  /** One request for all watches of one thing, and each of them settled right after it. */
  const lookAndSettle = (
    records: readonly [Record, ...Record[]],
    every: number
  ) => inTurn(thingKey(records[0].thing), lookAtThing(records, every));

  const lookAtThing = (
    records: readonly [Record, ...Record[]],
    every: number
  ) =>
    Effect.gen(function* lookThenSettle() {
      const [first] = records;
      const now = yield* Clock.currentTimeMillis;
      // Another look of this pass was refused: the rest of its account waits too.
      if (rests.msOf(first.thing, now) > 0) {
        return [];
      }
      const thing = thingKey(first.thing);
      // State not answering here must not stop the pass: others may have sent an event and not
      // written so yet.
      const before = yield* newestSeen(thing).pipe(
        Effect.orElseSucceed(() => newestOf(records))
      );
      const result = yield* lookAt(first.thing, before).pipe(Effect.result);
      // What a service asks for counts from its answer.
      const answered = yield* Clock.currentTimeMillis;
      const wait =
        result._tag === "Success"
          ? 0
          : waitAfter(result.failure, there.failuresOf(thing) + 1, every);
      there.noteAsked(
        thing,
        records.map(({ watch_id }) => watch_id),
        result._tag === "Failure"
          ? { failed: true, now: answered, wait }
          : { failed: false, now, wait }
      );
      if (result._tag === "Failure") {
        rests.note(first.thing, answered, result.failure);
      }
      return yield* settleAll(records, (record) =>
        result._tag === "Success"
          ? foundLook(options, record, result.success, now)
          : failedLook(record, {
              counts: !isDown(result.failure),
              reason: result.failure.message,
            })
      );
    });

  const settleAll = (
    records: readonly Record[],
    found: ((record: Record) => Record) | undefined
  ) =>
    Effect.forEach([...records], (record) =>
      settle(record, found).pipe(
        // State did not answer: the next pass does it again, under the same event_id.
        Effect.orElseSucceed((): Outcome => "failed"),
        Effect.map((outcome) => ({ of: record.watch_id, outcome }))
      )
    );

  const passOver = Effect.gen(function* passOverWatches() {
    const every = yield* everyMs;
    const { open } = yield* store.open;
    const { due, others } = yield* sorted(open, every);
    const withoutLook = yield* settleAll(others, undefined);
    const looked = yield* Effect.forEach(
      due,
      (records) => lookAndSettle(records, every),
      { concurrency: LOOKS_AT_ONCE }
    );
    return reportOf(due.length, [...withoutLook, ...looked.flat()]);
  });

  const passes = onePass(passOver);
  const passLive = implement(watchLook, () => passes);

  const tick = Effect.gen(function* passWhenDue() {
    // Through the engine, so each pass is an invocation with its wide event and trace; only when
    // there is something to do.
    const { open, unknown } = yield* store.open;
    const { due, others } = yield* sorted(open, yield* everyMs);
    if (due.length + others.length > 0) {
      yield* call(watchLook, {}, { dispatch: "remote", timeout: PASS_LIMIT });
    }
    return unknown === 0
      ? undefined
      : `${unknown} were written by another version and do not run: call watch again`;
  });

  const functions = serve(
    passLive,
    implement(onEvent, (event) => Effect.succeed(event)),
    implement(contract.watch, (input) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((asked_at) =>
          untilWritten(input.watch_id, start({ ...input, asked_at }))
        )
      )
    ),
    implement(contract.unwatch, ({ watch_id }) =>
      untilWritten(watch_id, stop(watch_id))
    ),
    implement(contract.watchStatus, ({ watch_id }) =>
      known(watch_id).pipe(
        Effect.flatMap(({ record }) => answer(record, untoldOf(record)))
      )
    )
  );
  const layer = Layer.effectDiscard(
    Effect.forkScoped(ticking(prefix, tick))
  ).pipe(Layer.provideMerge(functions));
  return { layer };
};
