// serve and call against a stand-in for the SDK client: no engine, the same error wrapping.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { initLoggerLayer } from "evlog/effect";
import { InvocationError } from "iii-sdk";
import type { IIIClient } from "iii-sdk";

import {
  call,
  defineFunction,
  EvlogLogger,
  IIIWorker,
  implement,
  serve,
} from "../src/index.ts";

class Shy extends Schema.TaggedError<Shy>()("Shy", { name: Schema.String }) {}

const greet = defineFunction({
  description: "Greets.",
  error: Shy,
  id: "test::greet",
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.Struct({ message: Schema.String }),
});

type Handler = (payload: unknown) => Promise<unknown>;

const fakeClient = (handlers: Map<string, Handler>) =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the stand-in has only what serve and call use
  ({
    async call({
      function_id,
      payload,
    }: {
      function_id: string;
      payload: unknown;
    }) {
      const handler = handlers.get(function_id);
      if (handler === undefined) {
        throw new InvocationError({
          code: "function_not_found",
          function_id,
          message: "Function not found",
        });
      }
      try {
        return await handler(payload);
      } catch (error) {
        throw new InvocationError({
          code: "invocation_failed",
          function_id,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    },
    currentInvocation: () => ({
      caller: { function_id: "test::caller", worker_name: "tester" },
      function_id: "test::greet",
      invocation_id: "inv-1",
      observe_depth: 0,
    }),
    registerFunction(id: string, handler: Handler) {
      handlers.set(id, handler);
      return { unregister: () => handlers.delete(id) };
    },
  }) as unknown as IIIClient;

const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) => {
  const events: WideEvent[] = [];
  const handlers = new Map<string, Handler>();
  const greetLive = implement(greet, ({ name }) =>
    Effect.gen(function* greetHandler() {
      const log = yield* EvlogLogger;
      log.set({ greeting: { name } });
      if (name === "") {
        return yield* new Shy({ name });
      }
      return { message: `Hello, ${name}` };
    })
  );
  const worker = Layer.succeed(IIIWorker, {
    client: fakeClient(handlers),
    name: "test-worker",
  });
  const live = serve(greetLive).pipe(
    Layer.provideMerge(worker),
    Layer.provideMerge(
      initLoggerLayer({
        drain: ({ event }) => {
          events.push(event);
        },
        silent: true,
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(live))
  );
  return { events, result };
};

await test("a call returns the decoded output and leaves one wide event", async () => {
  const { events, result } = await run(call(greet, { name: "Ada" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { message: "Hello, Ada" });
  assert.equal(events.length, 1);
  const [event] = events;
  assert.equal(event?.action, "test::greet");
  assert.equal(event?.outcome, "success");
  assert.deepEqual(event?.greeting, { name: "Ada" });
  assert.deepEqual(event?.iii, {
    caller: {
      function: "test::caller",
      invocation: undefined,
      worker: "tester",
    },
    function: "test::greet",
    invocation: "inv-1",
    worker: "test-worker",
  });
  assert.equal(typeof event?.durationMs, "number");
  assert.match(String(event?.traceId), /^[0-9a-f]{32}$/u);
});

await test("a typed failure comes back typed, and the wide event records it", async () => {
  const { events, result } = await run(call(greet, { name: "" }));
  assert.equal(result._tag, "Failure");
  assert.ok(result._tag === "Failure" && result.failure instanceof Shy);
  assert.equal(events[0]?.outcome, "failure");
  assert.equal(events[0]?.level, "error");
  assert.equal(events[0]?.failure, "Shy");
});

await test("invalid input fails the call before the handler runs", async () => {
  // A caller with an outdated contract sends a number where the function expects a string.
  const outdated = defineFunction({
    ...greet,
    input: Schema.Struct({ name: Schema.Number }),
  });
  const { events, result } = await run(call(outdated, { name: 42 }));
  assert.ok(result._tag === "Failure" && result.failure._tag === "CallFailed");
  assert.match(result.failure.message, /^invalid input for test::greet/u);
  assert.equal(events[0]?.greeting, undefined);
  assert.equal(events[0]?.outcome, "failure");
});
