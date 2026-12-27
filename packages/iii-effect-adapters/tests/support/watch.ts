// A stand-in service with one kind of thing, its watch, and the clock on TestClock.
import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { CallFailed, call, memoryState } from "iii-effect";
import type { IIIWorker, MemoryState, ObserverFilter } from "iii-effect";

import type { Owner } from "../../src/owner.ts";
import { defineWatch } from "../../src/watch-contract.ts";
import type { Quota } from "../../src/watch-rest.ts";
import { watching } from "../../src/watch.ts";
import type { Limits, LookFailure } from "../../src/watch.ts";
import { testWorker } from "./test-worker.ts";
import { realSleep } from "./wait.ts";

export const card = defineWatch({
  called: "a card",
  doneWhen: "closed",
  kinds: "moved, commented, closed",
  prefix: "stand-in::card",
  readWith: "stand-in::cards::get",
  snapshot: Schema.Struct({
    column: Schema.String,
    comments: Schema.Int,
    state: Schema.String,
  }),
  // What a worker hands over is person-approval's, and tested with each worker's own watch.
  takesOnly: (input) => input,
  thing: Schema.Struct({ card_id: Schema.String }),
});
type Told = typeof card.onEvent.input.Type;
type Card = typeof card.thing.Type;

// TestClock starts at 0. Moving it to a date would run every tick of the watch's clock on the way.
const inMinutes = (minutes: number) => new Date(minutes * 60_000).toISOString();

export interface Board {
  column: string;
  comments: number;
  state: string;
}

interface Service {
  readonly change: (next: Partial<Board>) => void;
  down: LookFailure | undefined;
  looks: number;
  /** The column each look was told the thing was in before. */
  readonly before: string[];
  filter: ObserverFilter;
  observed: boolean;
  readonly told: Told[];
  version: number;
}

export const setup = (
  options: {
    readonly state?: MemoryState;
    readonly limits?: Partial<Limits>;
    /** One wait for all cards, as for all things of an account. */
    readonly quota?: Quota<Card>;
    /** Names the thing's account, before anything is asked of the service. */
    readonly withAccount?: (card: Card) => Card;
    /** Asked of the service before the watch starts, as for the thing's site. */
    /** The account the card is read from. */
    readonly owner?: Owner;
    readonly pin?: () => Effect.Effect<void, LookFailure>;
    /** What is news, when it is not a move or a comment. */
    readonly news?: (now: Board) => readonly string[];
    readonly refuseRaise?: () => boolean;
    /** The code a refused raise fails with; `TIMEOUT` when absent, which may have landed. */
    readonly refusedAs?: string;
    /** What a look makes of the board, given what it was told the card was before. */
    readonly found?: (now: Board, before: Board | undefined) => Board;
    /** A call that gets no answer. */
    readonly loses?: (functionId: string) => boolean;
    /** Runs while the event is on its way to its observers. */
    readonly duringRaise?: () => Effect.Effect<void>;
    /** Runs while the thing is being read. */
    readonly duringLook?: (
      thing: string
    ) => Effect.Effect<void, never, IIIWorker>;
    /** The event reached its observers although its answer was lost. */
    readonly loseAnswer?: () => boolean;
  } = {}
) => {
  const board: Board = { column: "todo", comments: 0, state: "open" };
  const told: Told[] = [];
  const down: LookFailure | undefined = undefined;
  const service: Service = {
    down,
    filter: { "input.watch_id": { $in: ["w1", "w2"] } },
    before: [],
    looks: 0,
    observed: true,
    told,
    version: 1,
    change: (next) => {
      Object.assign(board, next);
      service.version += 1;
    },
  };
  const watch = watching({
    contract: card,
    done: ({ state }) => (state === "closed" ? "closed" : undefined),
    every: Effect.succeed("1 minute" as const),
    limits: options.limits ?? {},
    look: ({ card_id }, before) =>
      Effect.gen(function* look() {
        service.looks += 1;
        service.before.push(before?.snapshot.column ?? "");
        // What the service answers is what holds when it is asked, however long that takes.
        const now = { ...board };
        yield* options.duringLook?.(card_id) ?? Effect.void;
        return yield* service.down === undefined
          ? Effect.succeed({
              snapshot: options.found?.(now, before?.snapshot) ?? now,
              version: String(service.version),
            })
          : Effect.fail(service.down);
      }),
    news: (before, now) => {
      if (options.news !== undefined) {
        return before.column === now.column ? [] : options.news(now);
      }
      return [
        ...(before.column === now.column ? [] : ["moved"]),
        ...(before.comments === now.comments ? [] : ["commented"]),
      ];
    },
    pin: (thing) => Effect.as(options.pin?.() ?? Effect.void, thing),
    withAccount: (thing) =>
      Effect.succeed({
        owner: options.owner,
        thing: options.withAccount?.(thing) ?? thing,
      }),
    quota: options.quota ?? {
      of: Schema.encodeSync(Schema.fromJsonString(Schema.Unknown)),
      until: new Map(),
    },
    progress: (kinds) => kinds.some((kind) => kind !== "commented"),
  });
  const layer = watch.layer.pipe(
    Layer.provideMerge(
      testWorker({
        intercept: (made, proceed) => {
          if (options.loses?.(made.functionId) === true) {
            return Effect.fail(
              new CallFailed({
                code: "TIMEOUT",
                functionId: made.functionId,
                message: "no answer",
              })
            );
          }
          if (made.functionId !== card.onEvent.id) {
            return proceed;
          }
          if (options.refuseRaise?.() === true) {
            return Effect.fail(
              new CallFailed({
                code: options.refusedAs ?? "TIMEOUT",
                functionId: made.functionId,
                message: "no answer",
              })
            );
          }
          told.push(Schema.decodeUnknownSync(card.onEvent.input)(made.payload));
          return options.loseAnswer?.() === true
            ? Effect.andThen(
                proceed,
                Effect.fail(
                  new CallFailed({
                    code: "TIMEOUT",
                    functionId: made.functionId,
                    message: "the answer was lost",
                  })
                )
              )
            : Effect.tap(proceed, () => options.duringRaise?.() ?? Effect.void);
        },
        observed: () => service.observed,
        observers: () => (service.observed ? [service.filter] : []),
        state: options.state ?? memoryState(),
      })
    ),
    Layer.provideMerge(TestClock.layer())
  );
  return { kept: watch.kept, layer, service };
};

export const begin = (id = "w1", minutes = 600, cardId = "c1") =>
  call(card.watch, {
    expires_at: inMinutes(minutes),
    thing: { card_id: cardId },
    watch_id: id,
  });
export const status = (id = "w1") => call(card.watchStatus, { watch_id: id });
export const wait = (minutes: number) =>
  Effect.gen(function* waitMinutes() {
    for (let step = 0; step < minutes * 4; step += 1) {
      yield* TestClock.adjust("15 seconds");
      yield* realSleep(0);
    }
  });

/** The kinds of items, in their order. */
export const kindsOf = (items: Told["items"]) => items.map(({ kind }) => kind);
/** The kinds each event told, by event. */
export const kindsTold = ({ service }: ReturnType<typeof setup>) =>
  service.told.map(({ items }) => kindsOf(items));

export const run = async <A, E>(
  { layer }: ReturnType<typeof setup>,
  body: Effect.Effect<A, E, IIIWorker>
) => await Effect.runPromise(body.pipe(Effect.provide(layer)));
