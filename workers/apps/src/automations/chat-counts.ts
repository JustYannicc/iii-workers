// How many chats each automation started, and how many items got none, so that nothing is left out
// without a word. One record per automation, every change a compare-and-set that is on disk first.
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
  count: Schema.Int,
  since: Schema.Finite,
});
export type LeftOut = typeof LeftOutSchema.Type;

const StoredChats = Schema.Struct({
  /** The chats of the last day, each once however often it was tried. */
  at: Schema.Array(Schema.Struct({ at: Schema.Finite, id: Schema.String })),
  /** The items without a chat that nobody was told of, and when the latest was. */
  left: Schema.optionalKey(
    Schema.Struct({ ...LeftOutSchema.fields, last: Schema.Finite })
  ),
  saidAt: Schema.optionalKey(Schema.Finite),
  /** What is being told: kept apart, so that one left out meanwhile is told next time. */
  saying: Schema.optionalKey(LeftOutSchema),
});
type Chats = typeof StoredChats.Type;
const table: Table<Chats> = { codec: Schema.toCodecJson(StoredChats) };

/** One chat of a run: `id` names it, the same however often it is tried. */
export interface Starting {
  readonly automation: string;
  readonly id: string;
  readonly most: { readonly day: number; readonly run: number };
  readonly run: string;
}

/** What is kept from now on, and what is answered; nothing is written where it stays as it is. */
type Changed<A> = readonly [answer: A, next?: Chats];

const begun = (
  was: Chats,
  { id, most, run }: Starting,
  now: number
): Changed<boolean> => {
  const name = `${run}/${id}`;
  if (was.at.some((one) => one.id === name)) {
    return [true];
  }
  const at = was.at.filter((one) => one.at > now - DAY);
  const ofRun = at.filter((one) => one.id.startsWith(`${run}/`));
  return at.length < most.day && ofRun.length < most.run
    ? [true, { ...was, at: [...at, { at: now, id: name }] }]
    : [false];
};

const due = (was: Chats, now: number): Changed<LeftOut | undefined> => {
  if (was.saying !== undefined) {
    return [was.saying];
  }
  const { left, ...rest } = was;
  // Not while more may follow at once, and once an hour at most.
  const isDue =
    left !== undefined &&
    left.last <= now - MINUTE &&
    (was.saidAt === undefined || was.saidAt <= now - HOUR);
  if (!isDue) {
    return [undefined];
  }
  const saying = { count: left.count, since: left.since };
  return [saying, { ...rest, saying }];
};

/** Rounds of a change that keeps meeting somebody else's. */
const ROUNDS = 10;

type Kept<A> = Effect.Effect<A, CallFailed>;

export class ChatCounts extends Context.Service<
  ChatCounts,
  {
    /** Counts a chat, and answers whether it may be started; one counted before may, again. */
    readonly begin: (starting: Starting, now: number) => Kept<boolean>;
    /** Counts an item that got no chat. */
    readonly leaveOut: (automation: string, now: number) => Kept<void>;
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
            const [answer, next] = make(
              Option.getOrElse(was, (): Chats => ({ at: [] }))
            );
            if (next === undefined) {
              return answer;
            }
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
          change(starting.automation, (was) => begun(was, starting, now)),
        due: (automation, now) => change(automation, (was) => due(was, now)),
        leaveOut: (automation, now) =>
          change(automation, (was) => {
            const { count = 0, since = now } = was.left ?? {};
            const left = { count: count + 1, last: now, since };
            return [undefined, { ...was, left }];
          }),
        said: (automation, now) =>
          change(automation, ({ saying, ...rest }) =>
            saying === undefined
              ? [undefined]
              : [undefined, { ...rest, saidAt: now }]
          ),
      });
    })
  );
