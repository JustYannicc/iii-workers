// The automations and their runs, in the state worker: every write a compare-and-set that is on disk
// before it counts. A run under way holds its steps and what started it; once over, only a line of it
// is kept, so an automation that ran a thousand times is as quick to read as a new one.
import { Context, Effect, Layer, Option, Schema, Semaphore } from "effect";
import type { IIIWorker } from "iii-effect";
import { makeStateJournal } from "iii-effect-workflow/journal";
import type { Table } from "iii-effect-workflow/journal";
import { CallFailed } from "iii-effect/contract";

import { StoredAutomation } from "./contracts.ts";
import type { Automation } from "./contracts.ts";
import { DefinitionSchema } from "./definition.ts";

const WORKER = "apps";
const AUTOMATIONS = "apps.automations";
const STARTS = "apps.starts";
const LAST = "apps.last";
const TOLD = "apps.told";
const TOKEN = { key: "token", scope: "apps.router" };

interface Key {
  readonly automation: string;
  readonly id: string;
}
const liveSlot = ({ automation, id }: Key) => ({
  key: id,
  scope: `apps.runs.${automation}`,
});
const overSlot = ({ automation, id }: Key) => ({
  key: id,
  scope: `apps.over.${automation}`,
});

const toldSlot = (key: string) => ({ key, scope: TOLD });
const startsSlot = (key: string) => ({ key, scope: STARTS });
const lastSlot = (key: string) => ({ key, scope: LAST });

const run = {
  automation: Schema.String,
  id: Schema.String,
  name: Schema.String,
  startedAt: Schema.Finite,
};

export const StoredRun = Schema.Struct({
  ...run,
  event: Schema.Json,
  /** How often the harness was asked to go on with it since it last did, and when. */
  retried: Schema.optionalKey(
    Schema.Struct({ at: Schema.Finite, times: Schema.Int })
  ),
  /** Which calls it waits for with nothing there for the person to answer, and since when. */
  waitsForNothing: Schema.optionalKey(
    Schema.Struct({ calls: Schema.String, since: Schema.Finite })
  ),
  /** `starting` until the harness has it. */
  state: Schema.Literals(["starting", "running"]),
  /** The steps as they were when it started: a change reaches the next run, not this one. */
  steps: DefinitionSchema.fields.steps,
  /** Why it is to end: it makes no call any more, and stays here until the harness stopped it too. */
  stopping: Schema.optionalKey(Schema.String),
});
export type Run = typeof StoredRun.Type;

export const StoredEnd = Schema.Struct({
  ...run,
  endedAt: Schema.Finite,
  state: Schema.Literals(["done", "failed"]),
  why: Schema.optionalKey(Schema.String),
});
export type Ended = typeof StoredEnd.Type;

const StoredStarts = Schema.Struct({ at: Schema.Array(Schema.Finite) });

const automations: Table<Automation> = {
  codec: Schema.toCodecJson(StoredAutomation),
};
const live: Table<Run> = { codec: Schema.toCodecJson(StoredRun) };
const over: Table<Ended> = { codec: Schema.toCodecJson(StoredEnd) };
const anything: Table<Schema.Json> = { codec: Schema.toCodecJson(Schema.Json) };
const readEnd = Schema.decodeUnknownOption(over.codec);
const starts: Table<typeof StoredStarts.Type> = {
  codec: Schema.toCodecJson(StoredStarts),
};
const StoredTold = Schema.Struct({
  /** The messages of the last day, each once however often it was tried. */
  at: Schema.Array(Schema.Struct({ at: Schema.Finite, id: Schema.String })),
  /** The one that said there is more in Apps, and when. */
  more: Schema.optionalKey(
    Schema.Struct({ at: Schema.Finite, id: Schema.String })
  ),
});
type Told = typeof StoredTold.Type;
const told: Table<Told> = { codec: Schema.toCodecJson(StoredTold) };
const tokens: Table<string> = { codec: Schema.toCodecJson(Schema.String) };

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** The most messages of one run, and of one automation within a day. */
export const MOST_TOLD = { day: 10, run: 3 } as const;

/** One message of a run: `id` names it, the same however often it is tried. */
export interface Telling {
  readonly automation: string;
  /** How many the run asked for before this one. */
  readonly before: number;
  readonly id: string;
}
/** To be sent; tried before; to be sent as the one word that there is more in Apps; or not at all. */
export type Turn = "message" | "tried" | "more" | "none";

/** Whose turn it is, and what is kept of it when that is new. */
interface Counted {
  readonly next: Told | undefined;
  readonly turn: Turn;
}
const verdict = (turn: Turn, next?: Told): Counted => ({ next, turn });

const turnOf = (was: Told, telling: Telling, now: number): Counted => {
  const { id } = telling;
  if (was.at.some((one) => one.id === id)) {
    return verdict("tried");
  }
  const at = was.at.filter((one) => one.at > now - DAY);
  if (at.length < MOST_TOLD.day && telling.before < MOST_TOLD.run) {
    return verdict("message", { ...was, at: [...at, { at: now, id }] });
  }
  if (was.more !== undefined && was.more.at > now - DAY) {
    return verdict("none");
  }
  return verdict("more", { at, more: { at: now, id } });
};

/** Rounds of a change that keeps meeting somebody else's. */
const ROUNDS = 10;

type Kept<A> = Effect.Effect<A, CallFailed>;

export class Store extends Context.Service<
  Store,
  {
    readonly automation: (id: string) => Kept<Option.Option<Automation>>;
    readonly automations: Kept<readonly Automation[]>;
    /** False when one with that id is there already. */
    readonly create: (automation: Automation) => Kept<boolean>;
    /** False when it is no longer `was`. */
    readonly replace: (was: Automation, now: Automation) => Kept<boolean>;
    /** Whether a run with that id is there, under way or over. */
    readonly has: (key: Key) => Kept<boolean>;
    readonly run: (key: Key) => Kept<Option.Option<Run>>;
    /** The runs under way. */
    readonly live: (automation: string) => Kept<readonly Run[]>;
    readonly over: (automation: string) => Kept<readonly Ended[]>;
    /** The one that ended with the latest start, without reading the others. */
    readonly last: (automation: string) => Kept<Option.Option<Ended>>;
    /** False when this run was there already: the same event, delivered twice. */
    readonly begin: (run: Run) => Kept<boolean>;
    /** The harness has it. */
    readonly taken: (run: Run) => Kept<void>;
    /** Marks a run as to be stopped; none when it is over already. */
    readonly markStopping: (key: Key, why: string) => Kept<Option.Option<Run>>;
    /** Keeps how often it was tried again; false when it ended or changed meanwhile. */
    readonly keepRetried: (run: Run, retried: Run["retried"]) => Kept<boolean>;
    /** Keeps what it waits for with nothing to answer; false when it ended or changed meanwhile. */
    readonly keepWaiting: (
      run: Run,
      waits: Run["waitsForNothing"]
    ) => Kept<boolean>;
    /** Writes how a run ended; a second end changes nothing. */
    readonly end: (run: Run, at: number, why?: string) => Kept<void>;
    readonly forget: (run: Ended) => Kept<void>;
    /** Counts a start and answers none, or how many the last hour had once that is `most`. */
    readonly countStart: (
      automation: string,
      now: number,
      most: number
    ) => Kept<Option.Option<number>>;
    readonly forgetStarts: (automation: string) => Kept<void>;
    /** Counts a message to the person, and answers whether it is still one to send. */
    readonly countTold: (telling: Telling, now: number) => Kept<Turn>;
    /** What llm-router knows this worker's provider by; it refuses to be told again without it. */
    readonly token: Kept<Option.Option<string>>;
    readonly keepToken: (token: string) => Kept<void>;
  }
>()("apps/Store") {}

export const storeLayer: Layer.Layer<Store, never, IIIWorker> = Layer.effect(
  Store,
  Effect.gen(function* openStore() {
    const journal = yield* makeStateJournal({
      base: AUTOMATIONS,
      flush: true,
      retryFor: "20 seconds",
      timeout: "5 seconds",
      worker: WORKER,
    });
    const slot = (key: string) => ({ key, scope: AUTOMATIONS });
    const isOver = (key: Key) =>
      journal.get(over, overSlot(key)).pipe(Effect.map(Option.isSome));
    // One start is counted at a time: many at once would keep meeting each other's writes.
    const counting = yield* Semaphore.make(1);
    const keepLast = (ended: Ended) =>
      Effect.gen(function* keepLatest() {
        const slotOfLast = lastSlot(ended.automation);
        for (let round = 0; round < ROUNDS; round += 1) {
          // As it is written: one that no longer reads is replaced, never in a run's way.
          const was = yield* journal.get(anything, slotOfLast);
          const latest = was.pipe(Option.flatMap(readEnd));
          if (
            Option.isSome(latest) &&
            latest.value.startedAt > ended.startedAt
          ) {
            return;
          }
          const now = yield* Schema.encodeEffect(over.codec)(ended).pipe(
            Effect.orDie
          );
          const wrote = Option.isNone(was)
            ? Option.isNone(yield* journal.create(anything, slotOfLast, now))
            : yield* journal.swap(anything, slotOfLast, was.value, now);
          if (wrote) {
            return;
          }
        }
      });
    return Store.of({
      automation: (id) => journal.get(automations, slot(id)),
      automations: journal.list(automations, AUTOMATIONS),
      begin: (started) =>
        Effect.gen(function* beginRun() {
          const was = yield* journal.create(live, liveSlot(started), started);
          if (Option.isSome(was)) {
            return false;
          }
          // Looked at after the write: a run is kept as over before it stops being under way, so
          // one that ended just now is found here.
          if (yield* isOver(started)) {
            yield* journal.remove(liveSlot(started));
            return false;
          }
          return true;
        }),
      countStart: (automation, now, most) =>
        Effect.gen(function* countOne() {
          for (let round = 0; round < ROUNDS; round += 1) {
            const was = yield* journal.get(starts, startsSlot(automation));
            const recent = Option.match(was, {
              onNone: (): readonly number[] => [],
              onSome: ({ at }) => at.filter((time) => time > now - HOUR),
            });
            if (recent.length >= most) {
              return Option.some(recent.length);
            }
            const next = { at: [...recent, now] };
            const wrote = Option.isNone(was)
              ? Option.isNone(
                  yield* journal.create(starts, startsSlot(automation), next)
                )
              : yield* journal.swap(
                  starts,
                  startsSlot(automation),
                  was.value,
                  next
                );
            if (wrote) {
              break;
            }
          }
          return Option.none<number>();
        }).pipe((counted) => counting.withPermit(counted)),
      countTold: (telling, now) =>
        Effect.gen(function* countMessage() {
          const at = toldSlot(telling.automation);
          for (let round = 0; round < ROUNDS; round += 1) {
            const was = yield* journal.get(told, at);
            const { next, turn } = turnOf(
              Option.getOrElse(was, (): Told => ({ at: [] })),
              telling,
              now
            );
            if (next === undefined) {
              return turn;
            }
            const wrote = Option.isNone(was)
              ? Option.isNone(yield* journal.create(told, at, next))
              : yield* journal.swap(told, at, was.value, next);
            if (wrote) {
              return turn;
            }
          }
          // Not counted is not sent: the step fails, and says so.
          return yield* new CallFailed({
            code: "conflict",
            functionId: "state::set",
            message: "The messages of this automation could not be counted.",
          });
        }).pipe((counts) => counting.withPermit(counts)),
      create: (automation) =>
        journal
          .create(automations, slot(automation.id), automation)
          .pipe(Effect.map(Option.isNone)),
      end: (
        {
          event: _event,
          retried: _retried,
          steps: _steps,
          stopping: _stopping,
          waitsForNothing: _waits,
          ...ended
        },
        at,
        why
      ) =>
        Effect.gen(function* endRun() {
          const done: Ended = { ...ended, endedAt: at, state: "done" };
          const how: Ended =
            why === undefined ? done : { ...done, state: "failed", why };
          const was = yield* journal.create(over, overSlot(ended), how);
          // Also for an end kept before: a stop between the two writes would leave an older one shown.
          yield* keepLast(Option.getOrElse(was, () => how));
          yield* journal.remove(liveSlot(ended));
        }),
      forget: (ended) => journal.remove(overSlot(ended)),
      forgetStarts: (automation) => journal.remove(startsSlot(automation)),
      has: (key) =>
        journal
          .get(live, liveSlot(key))
          .pipe(
            Effect.flatMap((found) =>
              Option.isSome(found) ? Effect.succeed(true) : isOver(key)
            )
          ),
      keepRetried: (started, retried) => {
        // What it waited for before belongs to the turn that failed.
        const { retried: _was, waitsForNothing: _waits, ...rest } = started;
        return journal.swap(
          live,
          liveSlot(started),
          started,
          retried === undefined ? rest : { ...rest, retried }
        );
      },
      keepWaiting: (started, waits) => {
        const { waitsForNothing: _was, ...rest } = started;
        return journal.swap(
          live,
          liveSlot(started),
          started,
          waits === undefined ? rest : { ...rest, waitsForNothing: waits }
        );
      },
      markStopping: (key, why) =>
        Effect.gen(function* markStopping() {
          for (;;) {
            const was = yield* journal.get(live, liveSlot(key));
            if (Option.isNone(was) || was.value.stopping !== undefined) {
              return was;
            }
            const now = { ...was.value, stopping: why };
            if (yield* journal.swap(live, liveSlot(key), was.value, now)) {
              return Option.some(now);
            }
          }
        }),
      keepToken: (token) =>
        Effect.gen(function* keepToken() {
          const was = yield* journal.create(tokens, TOKEN, token);
          if (Option.isSome(was)) {
            yield* journal.swap(tokens, TOKEN, was.value, token);
          }
        }),
      last: (automation) => journal.get(over, lastSlot(automation)),
      live: (automation) =>
        journal.list(live, liveSlot({ automation, id: "" }).scope),
      over: (automation) =>
        journal.list(over, overSlot({ automation, id: "" }).scope),
      replace: (was, now) => journal.swap(automations, slot(was.id), was, now),
      run: (key) => journal.get(live, liveSlot(key)),
      taken: (started) =>
        journal
          .swap(live, liveSlot(started), started, {
            ...started,
            state: "running",
          })
          .pipe(Effect.asVoid),
      token: journal.get(tokens, TOKEN),
    });
  })
);
