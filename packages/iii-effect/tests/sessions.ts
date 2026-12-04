// What the session tests share: a worker whose one function touches a session, copies of it on
// one in-memory state worker, and a switchboard that slows, drops or fails their store calls.
import { setTimeout as delay } from "node:timers/promises";

import { Duration, Effect, Layer, Schema } from "effect";
import type { Stream } from "effect";
import type { WideEvent } from "evlog";

import {
  CallFailed,
  defineFunction,
  implement,
  serve,
  testLayer,
} from "../src/index.ts";
import type { MemoryState, Session } from "../src/index.ts";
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
  }),
  output: Schema.Struct({}),
});

const handlerFor = (session: Session<"chat">) =>
  implement(turn, (input) =>
    Effect.gen(function* turnHandler() {
      if (input.tokens !== undefined) {
        yield* session.add(input.chat, {
          usage: { tokens: input.tokens, turns: 1 },
        });
      }
      const fields = { chat: { last: input.text } };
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

/** What a test can do to one copy's store calls. */
export interface Switchboard {
  /** Every call's function id, in order. */
  readonly calls: string[];
  /** While true, every state call fails as if the state worker were away. */
  away: boolean;
  /** After a state call is applied, wait this long before answering (an interleaving). */
  answerAfter: ((call: StoreCall) => Duration.Input | undefined) | undefined;
  /** After a state call is applied, fail instead of answering (the answer lost). */
  loseAnswer: ((call: StoreCall) => boolean) | undefined;
}

export const switchboard = (): Switchboard => ({
  answerAfter: undefined,
  away: false,
  calls: [],
  loseAnswer: undefined,
});

const failure = (functionId: string, message: string) =>
  new CallFailed({ code: "TIMEOUT", functionId, message });

/** A copy of the worker: `test::turn` touching `session`, its store `state`, its events into `events`. */
export const copy = (options: {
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
        intercept: (call, proceed) =>
          Effect.gen(function* intercept() {
            board.calls.push(call.functionId);
            if (!call.functionId.startsWith("state::")) {
              return yield* proceed;
            }
            if (board.away) {
              return yield* failure(call.functionId, "state worker away");
            }
            const result = yield* proceed;
            const late = board.answerAfter?.(call);
            if (late !== undefined) {
              yield* Effect.sleep(Duration.fromInputUnsafe(late));
            }
            if (board.loseAnswer?.(call) === true) {
              return yield* failure(call.functionId, "answer lost");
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

export const sessionsIn = (events: readonly WideEvent[]) =>
  events.filter((event) => event.action === "chat");

export const turnsIn = (events: readonly WideEvent[]) =>
  events.filter((event) => event.action === turn.id);

const SCOPE = "sessions.signalbox-test.chat";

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
