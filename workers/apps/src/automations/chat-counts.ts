// How many chats each automation started, how many items got none and which runs failed, so that
// neither goes without a word. One record per automation, every change a compare-and-set that is on disk first.
import { Context, Effect, Layer, Option, Schema, Semaphore } from "effect";
import type { IIIWorker } from "iii-effect";
import { makeStateJournal } from "iii-effect-workflow/journal";
import type { Table } from "iii-effect-workflow/journal";
import { CallFailed } from "iii-effect/contract";

const SCOPE = "apps.chats";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const LeftOutSchema = Schema.Struct({
  /** The items without a chat. */
  count: Schema.Int,
  /** The runs that ended before their end. */
  runs: Schema.Array(Schema.String),
  since: Schema.Finite,
});
export type LeftOut = typeof LeftOutSchema.Type;

const StoredChats = Schema.Struct({
  /** The chats of the last day, each once however often it was tried. */
  at: Schema.Array(Schema.Struct({ at: Schema.Finite, id: Schema.String })),
  /** What nobody was told of, and when the latest was. */
  left: Schema.optionalKey(
    Schema.Struct({ ...LeftOutSchema.fields, last: Schema.Finite })
  ),
  saidAt: Schema.optionalKey(Schema.Finite),
  /** What is being told, and when it was tried: kept apart from what is left out meanwhile. */
  saying: Schema.optionalKey(
    Schema.Struct({ ...LeftOutSchema.fields, triedAt: Schema.Finite })
  ),
});
type Chats = typeof StoredChats.Type;
const codec = Schema.toCodecJson(StoredChats);
const readChats = Schema.decodeUnknownOption(codec);
/** As it is written: a record that no longer reads begins anew, and is in no run's way. */
const table: Table<Schema.Json> = { codec: Schema.toCodecJson(Schema.Json) };

/** One chat of a run: `id` names it, the same however often it is tried. */
export interface Starting {
  readonly automation: string;
  /** How many the run started before this one. */
  readonly before: number;
  readonly id: string;
  /** `all` is for every automation together, within a day. */
  readonly most: {
    readonly all: number;
    readonly day: number;
    readonly run: number;
  };
}

/** The record of all automations together: no automation's id has a bracket. */
const ALL = "(all)";

/** What is kept from now on, and what is answered; nothing is written where it stays as it is. */
type Changed<A> = readonly [answer: A, next?: Chats];

const begun = (
  was: Chats,
  { before, id, most }: Starting,
  now: number
): Changed<boolean> => {
  if (was.at.some((one) => one.id === id)) {
    return [true];
  }
  const at = was.at.filter((one) => one.at > now - DAY);
  return at.length < most.day && before < most.run
    ? [true, { ...was, at: [...at, { at: now, id }] }]
    : [false];
};

/** One more item without a chat, or one more run that ended early: each run once. */
const leaving = (was: Chats, now: number, run?: string): Chats => {
  const { count = 0, runs = [], since = now } = was.left ?? {};
  const isKnown =
    run === undefined ||
    runs.includes(run) ||
    was.saying?.runs.includes(run) === true;
  const left = {
    count: run === undefined ? count + 1 : count,
    last: now,
    runs: isKnown ? runs : [...runs, run],
    since,
  };
  return left.count === 0 && left.runs.length === 0 ? was : { ...was, left };
};

const due = (was: Chats, now: number): Changed<LeftOut | undefined> => {
  if (was.saying !== undefined) {
    // One that did not go out is tried once an hour, not at every look.
    return was.saying.triedAt > now - HOUR
      ? [undefined]
      : [was.saying, { ...was, saying: { ...was.saying, triedAt: now } }];
  }
  const { left, ...rest } = was;
  // Not while more may follow at once, unless they keep coming, and once an hour at most. Failed runs
  // alone once a day: one that fails every hour would else say so every hour.
  const pause = left?.count === 0 ? DAY : HOUR;
  const isDue =
    left !== undefined &&
    (left.last <= now - MINUTE || left.since <= now - 10 * MINUTE) &&
    (was.saidAt === undefined || was.saidAt <= now - pause);
  if (!isDue) {
    return [undefined];
  }
  const { last: _last, ...told } = left;
  return [told, { ...rest, saying: { ...told, triedAt: now } }];
};

/** Rounds of a change that keeps meeting somebody else's. */
const ROUNDS = 10;

type Kept<A> = Effect.Effect<A, CallFailed>;

export class ChatCounts extends Context.Service<
  ChatCounts,
  {
    /** Counts a chat, and answers whether it may be started; one counted before may, again. */
    readonly begin: (starting: Starting, now: number) => Kept<boolean>;
    /** Counts an item that got no chat, or with `run` a run that ended early. */
    readonly leaveOut: (
      automation: string,
      now: number,
      run?: string
    ) => Kept<void>;
    /** What nobody was told of yet: items and early ends together. */
    readonly untold: (automation: string) => Kept<number | null>;
    /** What the person is to be told now of those: the same until `said`. */
    readonly due: (
      automation: string,
      now: number
    ) => Kept<LeftOut | undefined>;
    readonly said: (automation: string, now: number) => Kept<void>;
  }
>()("apps/ChatCounts") {}

export const chatCountsLayer: Layer.Layer<ChatCounts, never, IIIWorker> =
  Layer.effect(
    ChatCounts,
    Effect.gen(function* openCounts() {
      const journal = yield* makeStateJournal({
        base: SCOPE,
        flush: true,
        retryFor: "20 seconds",
        timeout: "5 seconds",
        worker: "apps",
      });
      // One change at a time: many at once would keep meeting each other's writes.
      const changing = yield* Semaphore.make(1);
      const change = <A>(
        automation: string,
        make: (was: Chats) => Changed<A>
      ): Kept<A> =>
        Effect.gen(function* changeOne() {
          const slot = { key: automation, scope: SCOPE };
          for (let round = 0; round < ROUNDS; round += 1) {
            const was = yield* journal.get(table, slot);
            const [answer, changed] = make(
              was.pipe(
                Option.flatMap(readChats),
                Option.getOrElse((): Chats => ({ at: [] }))
              )
            );
            if (changed === undefined) {
              return answer;
            }
            const next = yield* Schema.encodeEffect(codec)(changed).pipe(
              Effect.orDie
            );
            const wrote = Option.isNone(was)
              ? Option.isNone(yield* journal.create(table, slot, next))
              : yield* journal.swap(table, slot, was.value, next);
            if (wrote) {
              return answer;
            }
          }
          return yield* new CallFailed({
            code: "conflict",
            functionId: "state::set",
            message: "The chats of this automation could not be counted.",
          });
        }).pipe((changes) => changing.withPermit(changes));
      return ChatCounts.of({
        begin: (starting, now) =>
          Effect.gen(function* beginOne() {
            const { all } = starting.most;
            // Asked first and counted last, so that one its own automation leaves out takes no place of all.
            const isOwn = yield* change(starting.automation, (was) => [
              begun(was, starting, now)[0],
            ]);
            const together = { ...starting, before: 0 };
            return (
              isOwn &&
              (yield* change(ALL, (was) =>
                begun(
                  was,
                  { ...together, most: { all, day: all, run: 1 } },
                  now
                )
              )) &&
              (yield* change(starting.automation, (was) =>
                begun(was, starting, now)
              ))
            );
          }),
        due: (automation, now) => change(automation, (was) => due(was, now)),
        leaveOut: (automation, now, run) =>
          change(automation, (was) => [undefined, leaving(was, now, run)]),
        said: (automation, now) =>
          change(automation, ({ saying, ...rest }) =>
            saying === undefined
              ? [undefined]
              : [undefined, { ...rest, saidAt: now }]
          ),
        untold: (automation) =>
          changing.withPermit(
            Effect.gen(function* countUntold() {
              const stored = yield* journal.get(table, {
                key: automation,
                scope: SCOPE,
              });
              if (Option.isNone(stored)) {
                return 0;
              }
              const chats = readChats(stored.value);
              if (Option.isNone(chats)) {
                return null;
              }
              const { left, saying } = chats.value;
              return [left, saying].reduce(
                (sum, one) => sum + (one?.count ?? 0) + (one?.runs.length ?? 0),
                0
              );
            })
          ),
      });
    })
  );
