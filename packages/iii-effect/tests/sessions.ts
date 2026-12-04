// What the session tests share: a worker whose one function touches a session, its in-memory
// state worker, and a switchboard that slows, drops, delays or refuses its store calls.
import { setTimeout as delay } from "node:timers/promises";

import { Duration, Effect, Layer, Schema } from "effect";
import type { Context, Stream } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";

import {
  CallFailed,
  call,
  defineFunction,
  implement,
  serve,
  testLayer,
} from "../src/index.ts";
import type { IIIWorker, MemoryState, Session } from "../src/index.ts";
import { at } from "./events.ts";

export { at } from "./events.ts";

export const turn = defineFunction({
  description: "One turn of a conversation.",
  id: "test::turn",
  input: Schema.Struct({
    chat: Schema.String,
    end: Schema.optional(Schema.Boolean),
    text: Schema.String,
    tokens: Schema.optional(Schema.Int),
    /** Put something JSON cannot hold on the session. */
    unjson: Schema.optional(Schema.Literals(["bigint", "cycle"])),
  }),
  output: Schema.Struct({}),
});

const unjson = (kind: "bigint" | "cycle" | undefined) => {
  if (kind === "bigint") {
    return { big: 1n };
  }
  if (kind === "cycle") {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    return { cycle };
  }
  return {};
};

const handlerFor = (session: Session<"chat">) =>
  implement(turn, (input) =>
    Effect.gen(function* turnHandler() {
      if (input.tokens !== undefined) {
        yield* session.add(input.chat, {
          usage: { tokens: input.tokens, turns: 1 },
        });
      }
      const fields = { chat: { last: input.text }, ...unjson(input.unjson) };
      yield* input.end === true
        ? session.close(input.chat, fields)
        : session.set(input.chat, fields);
      return {};
    })
  );

export interface StoreCall {
  readonly functionId: string;
  readonly payload: unknown;
}

/** What a test can do to the worker's store calls. */
export interface Switchboard {
  /** Every call's function id, in order. */
  readonly calls: string[];
  /** While true, every state call fails as if the state worker were away. */
  away: boolean;
  /** Wait this long before a state call is applied (a slow store). */
  holdFor: ((call: StoreCall) => Duration.Input | undefined) | undefined;
  /** After a state call is applied, wait this long before answering (an interleaving). */
  answerAfter: ((call: StoreCall) => Duration.Input | undefined) | undefined;
  /** After a state call is applied, fail instead of answering (the answer lost). */
  loseAnswer: ((call: StoreCall) => boolean) | undefined;
  /** Fail the call now (timed out) and apply it this much later (held up on a connection). */
  applyLate: ((call: StoreCall) => Duration.Input | undefined) | undefined;
  /** Refuse the call with this code, not applying it (the store says no). */
  refuse: ((call: StoreCall) => string | undefined) | undefined;
  /** Answer a compare-and-set as missed, not applying it. */
  miss: ((call: StoreCall) => boolean) | undefined;
}

export const switchboard = (): Switchboard => ({
  answerAfter: undefined,
  applyLate: undefined,
  away: false,
  holdFor: undefined,
  calls: [],
  loseAnswer: undefined,
  miss: undefined,
  refuse: undefined,
});

const failure = (code: string, functionId: string, message: string) =>
  new CallFailed({ code, functionId, message });

/** The worker: `test::turn` touching `session`, its store `state`, its events into `events`. */
export const sessionWorker = (options: {
  readonly session: Session<"chat">;
  readonly state: MemoryState;
  readonly events: WideEvent[];
  readonly board?: Switchboard;
  readonly reconnects?: Stream.Stream<void>;
}) => {
  const board = options.board ?? switchboard();
  return serve(handlerFor(options.session)).pipe(
    Layer.provide(options.session.layer),
    Layer.provideMerge(
      testLayer({
        intercept: (made, proceed) =>
          Effect.gen(function* intercept() {
            board.calls.push(made.functionId);
            if (!made.functionId.startsWith("state::")) {
              return yield* proceed;
            }
            if (board.away) {
              return yield* failure(
                "TIMEOUT",
                made.functionId,
                "state worker away"
              );
            }
            const refused = board.refuse?.(made);
            if (refused !== undefined) {
              return yield* failure(refused, made.functionId, "refused");
            }
            if (
              made.functionId === "state::compare-and-set" &&
              board.miss?.(made) === true
            ) {
              return { swapped: false };
            }
            const late = board.applyLate?.(made);
            if (late !== undefined) {
              yield* Effect.forkDetach(
                Effect.sleep(Duration.fromInputUnsafe(late)).pipe(
                  Effect.andThen(proceed),
                  Effect.ignore
                )
              );
              return yield* failure("TIMEOUT", made.functionId, "timed out");
            }
            const hold = board.holdFor?.(made);
            if (hold !== undefined) {
              yield* Effect.sleep(Duration.fromInputUnsafe(hold));
            }
            const result = yield* proceed;
            const after = board.answerAfter?.(made);
            if (after !== undefined) {
              yield* Effect.sleep(Duration.fromInputUnsafe(after));
            }
            if (board.loseAnswer?.(made) === true) {
              return yield* failure("TIMEOUT", made.functionId, "answer lost");
            }
            return result;
          }),
        name: "signalbox-test",
        onEvent: (event) => {
          options.events.push(event);
        },
        ...(options.reconnects === undefined
          ? {}
          : { reconnects: options.reconnects }),
        state: options.state,
      })
    )
  );
};

export const say = (
  worker: Context.Context<IIIWorker>,
  chat: string,
  text: string,
  more: {
    readonly end?: boolean;
    readonly tokens?: number;
    readonly unjson?: "bigint" | "cycle";
  } = {}
) => call(turn, { chat, text, ...more }).pipe(Effect.provideContext(worker));

export const sessionsIn = (events: readonly WideEvent[]) =>
  events.filter((event) => event.action === "chat");

export const turnsIn = (events: readonly WideEvent[]) =>
  events.filter((event) => event.action === turn.id);

export const SCOPE = "sessions.signalbox-test.chat";

/** The keys the in-memory state worker holds under the session scope. */
export const storedKeys = (state: MemoryState) => {
  const keys = at(state("state::list_keys", { scope: SCOPE })?.value, "keys");
  return Array.isArray(keys)
    ? keys.filter((key): key is string => typeof key === "string")
    : [];
};

export const storedValue = (state: MemoryState, key: string) =>
  state("state::get", { key, scope: SCOPE })?.value;

/** Let forked fibers run (a few real macrotasks), whatever the test clock says. */
export const settle = Effect.promise(async () => {
  await delay(2);
}).pipe(Effect.repeat({ times: 5 }));

/** Advance the test clock in steps, letting what wakes up run. */
export const advance = (seconds: number, step = 1) =>
  Effect.gen(function* advanceClock() {
    for (let passed = 0; passed < seconds; passed += step) {
      yield* TestClock.adjust(`${step} seconds`);
      yield* settle;
    }
  });

/** `value` for the first call `matching`, `undefined` for every other. */
export const once = <T>(matching: (made: StoreCall) => boolean, value: T) => {
  let used = false;
  return (made: StoreCall): T | undefined => {
    if (used || !matching(made)) {
      return undefined;
    }
    used = true;
    return value;
  };
};

/** Whether a store call is a compare-and-set storing a value in `phase`. */
export const isSwap = (made: StoreCall, phase?: "open" | "closing") =>
  made.functionId === "state::compare-and-set" &&
  (phase === undefined || at(made.payload, "value.phase") === phase);
