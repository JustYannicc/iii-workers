/* oxlint-disable max-classes-per-file -- a tagged error and two services, one line each. */
// serve and call on the test layer: no engine, the same failure path and wide events.
import assert from "node:assert/strict";

import { Context, Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { test, vi } from "vitest";

import {
  CallFailed,
  call,
  CurrentInvocation,
  defineFunction,
  EvlogLogger,
  eventText,
  implement,
  observe,
  serve,
  testLayer,
} from "../src/index.ts";
import type { IIIWorker } from "../src/index.ts";
import { at } from "./events.ts";

class Shy extends Schema.TaggedError<Shy>()("Shy", { name: Schema.String }) {}

const Name = Schema.Struct({ name: Schema.String });
const Message = Schema.Struct({ message: Schema.String });

const greet = defineFunction({
  description: "Greets.",
  error: Shy,
  id: "test::greet",
  input: Name,
  output: Message,
});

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

/** Run `effect` against `functions` served on a test worker; return its result and the events. */
const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  functions: Layer.Layer<never, never, IIIWorker> = serve(greetLive)
) => {
  const events: WideEvent[] = [];
  const live = functions.pipe(
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(live))
  );
  return { events, result };
};

test("a call returns the decoded output and leaves one wide event", async () => {
  const { events, result } = await run(call(greet, { name: "Ada" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { message: "Hello, Ada" });
  assert.equal(events.length, 1);
  const [event] = events;
  assert.equal(event?.action, "test::greet");
  assert.equal(event?.outcome, "success");
  assert.equal(event?.level, "info");
  assert.deepEqual(event?.greeting, { name: "Ada" });
  // Called from outside any invocation: no caller, as on the engine.
  assert.deepEqual(event?.iii, {
    function: "test::greet",
    invocation: "test-1",
    worker: "test-worker",
  });
  assert.equal(typeof event?.durationMs, "number");
  assert.match(String(event?.traceId), /^[0-9a-f]{32}$/u);
});

test("a typed failure comes back typed; its event records it with no stack", async () => {
  const { events, result } = await run(call(greet, { name: "" }));
  assert.ok(result._tag === "Failure" && result.failure instanceof Shy);
  const [event] = events;
  assert.equal(event?.outcome, "failure");
  assert.equal(event?.level, "error");
  assert.equal(event?.failure, "Shy");
  assert.equal(JSON.stringify(event).includes("stack"), false);
});

test("invalid input fails the call with code invalid_input before the handler runs", async () => {
  // A caller with an outdated contract sends a number where the function expects a string.
  const outdated = defineFunction({
    ...greet,
    input: Schema.Struct({ name: Schema.Int }),
  });
  const { events, result } = await run(call(outdated, { name: 42 }));
  assert.ok(result._tag === "Failure" && result.failure instanceof CallFailed);
  assert.equal(result.failure.code, "invalid_input");
  assert.match(result.failure.message, /^invalid input for test::greet/u);
  assert.equal(events[0]?.greeting, undefined);
  assert.equal(events[0]?.failure, "InvalidInput");
});

test("input the caller's own schema refuses fails with invalid_input and is never sent", async () => {
  const strict = defineFunction({
    ...greet,
    input: Schema.Struct({ name: Schema.NonEmptyString }),
  });
  const { events, result } = await run(call(strict, { name: "" }));
  assert.ok(result._tag === "Failure" && result.failure instanceof CallFailed);
  assert.equal(result.failure.code, "invalid_input");
  assert.equal(events.length, 0);
});

test("a defect fails the call; its event keeps a stack without this host's directories", async () => {
  const crash = defineFunction({ ...greet, id: "test::crash" });
  const message = `fetch https://api.example.com/v1/users failed for ${process.cwd()}/data/a b.json`;
  const crashLive = implement(crash, () => Effect.die(new Error(message)));
  const { events, result } = await run(
    call(crash, { name: "x" }),
    serve(crashLive)
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof CallFailed);
  const clean =
    "fetch https://api.example.com/v1/users failed for data/a b.json";
  assert.equal(result.failure.message, clean);
  assert.equal(at(events[0], "error.message"), clean);
  const stack = String(at(events[0], "error.stack"));
  assert.match(stack, /(?:^|[\s(])tests\/serve\.test\.ts:\d+:\d+/mu);
  assert.ok(!stack.includes(process.cwd()));
});

test("a handler's own logged error loses host paths in its cause too", async () => {
  const logs = defineFunction({ ...greet, id: "test::logs" });
  const logsLive = implement(logs, () =>
    Effect.gen(function* logsHandler() {
      const log = yield* EvlogLogger;
      log.error(
        new Error("outer", {
          cause: new Error(`open ${process.cwd()}/secret/x.json`),
        })
      );
      return { message: "ok" };
    })
  );
  const { events } = await run(call(logs, { name: "x" }), serve(logsLive));
  const text = JSON.stringify(events[0]);
  assert.ok(!text.includes(process.cwd()));
  assert.match(text, /open secret\/x\.json/u);
});

test("fields evlog cannot take do not fail the invocation", async () => {
  const odd = defineFunction({ ...greet, id: "test::getter" });
  const shared = { id: 1 };
  const oddLive = implement(odd, () =>
    Effect.gen(function* oddHandler() {
      const log = yield* EvlogLogger;
      log.set({
        odd: {
          fine: true,
          get broken(): unknown {
            throw new Error("no");
          },
        },
      });
      log.set({ first: shared });
      log.set({ second: shared });
      return { message: "ok" };
    })
  );
  const { events, result } = await run(
    call(odd, { name: "x" }),
    serve(oddLive)
  );
  assert.equal(result._tag, "Success");
  assert.equal(at(events[0], "odd.fine"), true);
  assert.equal(at(events[0], "odd.broken"), "[Unreadable]");
  assert.deepEqual(at(events[0], "second"), { id: 1 });
});

test("resources a handler acquires are released when its invocation ends", async () => {
  const log: string[] = [];
  const scoped = defineFunction({ ...greet, id: "test::scoped" });
  const scopedLive = implement(scoped, ({ name }) =>
    Effect.gen(function* scopedHandler() {
      yield* Effect.acquireRelease(
        Effect.sync(() => log.push(`open ${name}`)),
        () => Effect.sync(() => log.push(`close ${name}`))
      );
      return { message: name };
    })
  );
  const program = Effect.gen(function* twoCalls() {
    yield* call(scoped, { name: "a" });
    log.push("between");
    yield* call(scoped, { name: "b" });
  });
  await run(program, serve(scopedLive));
  assert.deepEqual(log, ["open a", "close a", "between", "open b", "close b"]);
});

test("an event with a value JSON cannot hold still arrives", async () => {
  const odd = defineFunction({ ...greet, id: "test::odd" });
  const oddLive = implement(odd, () =>
    Effect.gen(function* oddHandler() {
      const log = yield* EvlogLogger;
      const cycle: Record<string, unknown> = {};
      cycle.self = cycle;
      log.set({ odd: { big: 10n ** 20n, cycle, huge: "x".repeat(100_000) } });
      return { message: "ok" };
    })
  );
  const { events, result } = await run(
    call(odd, { name: "x" }),
    serve(oddLive)
  );
  assert.equal(result._tag, "Success");
  assert.equal(events.length, 1);
  const [event] = events;
  // Too big with the huge field: the core fields stay, the rest is named as dropped.
  assert.equal(event?.action, "test::odd");
  // evlog adds fields it finds in the environment (a commit hash under CI); they are dropped too.
  const dropped = at(event, "truncated.dropped");
  assert.ok(Array.isArray(dropped) && dropped.includes("odd"));
});

class Upper extends Context.Service<
  Upper,
  { readonly up: (s: string) => string }
>()("test/Upper") {}
class Suffix extends Context.Service<Suffix, { readonly suffix: string }>()(
  "test/Suffix"
) {}

test("handlers with different requirements are served together", async () => {
  const shout = defineFunction({ ...greet, id: "test::shout" });
  const sign = defineFunction({ ...greet, id: "test::sign" });
  const shoutLive = implement(shout, ({ name }) =>
    Effect.map(Effect.service(Upper), ({ up }) => ({ message: up(name) }))
  );
  const signLive = implement(sign, ({ name }) =>
    Effect.map(Effect.service(Suffix), ({ suffix }) => ({
      message: name + suffix,
    }))
  );
  const functions = serve(shoutLive, signLive).pipe(
    Layer.provide(Layer.succeed(Upper, { up: (s) => s.toUpperCase() })),
    Layer.provide(Layer.succeed(Suffix, { suffix: "!" }))
  );
  const program = Effect.all([
    call(shout, { name: "ada" }),
    call(sign, { name: "ada" }),
  ]);
  const { result } = await run(program, functions);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, [{ message: "ADA" }, { message: "ada!" }]);
});

test("a nested call: two events in one trace, the inner one naming the outer as caller", async () => {
  const welcome = defineFunction({
    description: "Welcomes through test::greet.",
    error: Schema.Union([Shy, CallFailed]),
    id: "test::welcome",
    input: Name,
    output: Message,
  });
  const welcomeLive = implement(welcome, ({ name }) =>
    Effect.map(call(greet, { name }), ({ message }) => ({
      message: `${message}!`,
    }))
  );
  const { events, result } = await run(
    call(welcome, { name: "Ada" }),
    serve(greetLive, welcomeLive)
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { message: "Hello, Ada!" });
  const inner = events.find((event) => event.action === "test::greet");
  const outer = events.find((event) => event.action === "test::welcome");
  assert.ok(inner !== undefined && outer !== undefined);
  assert.equal(inner.traceId, outer.traceId);
  assert.deepEqual(at(inner, "iii.caller"), {
    function: "test::welcome",
    invocation: at(outer, "iii.invocation"),
    worker: "test-worker",
  });
  // A typed failure two hops down still arrives typed, because welcome declares it.
  const blank = await run(
    call(welcome, { name: "" }),
    serve(greetLive, welcomeLive)
  );
  assert.ok(
    blank.result._tag === "Failure" && blank.result.failure instanceof Shy
  );
});

test("onObserve receives each observer the worker sets up; none of them fires", async () => {
  const observers: unknown[] = [];
  let greeted = 0;
  const counted = implement(greet, () =>
    Effect.sync(() => {
      greeted += 1;
      return { message: "hi" };
    })
  );
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* observeTwice() {
        yield* observe("cron::on-tick", greet, {
          id: "nightly",
          max_in_flight: 1,
        });
        yield* observe(
          { capture: ["input"], function_id: "state::on-changed" },
          "test::greet"
        );
      })
    ).pipe(
      Effect.provide(
        serve(counted).pipe(
          Layer.provideMerge(
            testLayer({
              onObserve: (observer) => {
                observers.push(observer);
              },
            })
          )
        )
      )
    )
  );
  assert.deepEqual(observers, [
    {
      options: { id: "nightly", max_in_flight: 1 },
      source: { function_id: "cron::on-tick" },
      target: "test::greet",
    },
    {
      options: {},
      source: { capture: ["input"], function_id: "state::on-changed" },
      target: "test::greet",
    },
  ]);
  assert.equal(greeted, 0);
});

test("a handler sees the call's payload as it arrived, and the wide event never carries it", async () => {
  const counted = defineFunction({
    description: "Counts.",
    id: "test::counted",
    input: Schema.Struct({ count: Schema.FiniteFromString }),
    output: Schema.Struct({ payload: Schema.Json }),
  });
  const countedLive = implement(counted, () =>
    Effect.gen(function* seePayload() {
      const invocation = yield* CurrentInvocation;
      return {
        payload: Schema.decodeUnknownSync(Schema.Json)(invocation?.payload),
      };
    })
  );
  const { events, result } = await run(
    call(counted, { count: 41_237 }),
    serve(countedLive)
  );
  assert.ok(result._tag === "Success");
  // As it arrived: the wire form, before the contract decoded it to a number, with the id of the
  // connection that called.
  const { _caller_worker_id: connection, ...sent } = Schema.decodeUnknownSync(
    Schema.Record(Schema.String, Schema.String)
  )(result.success.payload);
  assert.deepEqual(sent, { count: "41237" });
  assert.notEqual(connection, undefined);
  assert.equal(eventText(events).includes("41237"), false);
});

test("eventText removes the build commit from a logged event", async ({
  onTestFinished,
}) => {
  const commit = "17020f00112233445566778899aabbccddeeff00";
  vi.stubEnv("COMMIT_SHA", commit);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const { events } = await run(call(greet, { name: "Ada" }));
  assert.equal(events[0]?.commitHash, commit);
  assert.ok(!eventText(events).includes(commit));
});

test("eventText leaves out what the runtime makes up for each wide event, and keeps the rest", () => {
  const event: WideEvent = {
    duration: "72500ms",
    durationMs: 72_500,
    environment: "test",
    iii: { function: "w::f", invocation: "test-1" },
    level: "info",
    parentSpanId: "0072500000000000",
    service: "app",
    spanId: "7250000000000000",
    timestamp: "2026-12-13T02:35:43.725Z",
    traceId: "00000000000000000000000000072500",
    value: 3,
  };
  const text = eventText([event]);
  assert.equal(text.includes("72500"), false, text);
  assert.equal(
    text,
    '[{"environment":"test","iii":{"function":"w::f","invocation":"test-1"},"level":"info","service":"app","value":3}]'
  );
});

test("a test layer's caller stands for the worker that made a call from outside any invocation", async () => {
  const events: WideEvent[] = [];
  const live = serve(greetLive).pipe(
    Layer.provideMerge(
      testLayer({
        caller: { function: "harness::function::call", worker: "harness" },
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  await Effect.runPromise(
    Effect.result(call(greet, { name: "Ada" })).pipe(Effect.provide(live))
  );
  assert.deepEqual(at(events[0], "iii.caller"), {
    function: "harness::function::call",
    worker: "harness",
  });
});

const Nothing = Schema.Struct({});
const confirm = {
  description: "Confirms.",
  id: "test::confirm",
  input: Nothing,
  output: Nothing,
};

/** What a call of `contract` comes to while the engine does not say who made it. */
const fromUnsaid = async (contract: Parameters<typeof defineFunction>[0]) => {
  let started = 0;
  const spec = defineFunction({
    ...confirm,
    ...contract,
    input: Nothing,
    output: Nothing,
  });
  const result = await Effect.runPromise(
    Effect.result(call(spec, {})).pipe(
      Effect.provide(
        serve(
          implement(spec, () =>
            Effect.sync(() => {
              started += 1;
              return {};
            })
          )
        ).pipe(
          Layer.provideMerge(
            testLayer({
              caller: { recognised: "unanswered", worker: "billing" },
            })
          )
        )
      )
    )
  );
  return {
    code:
      result._tag === "Failure" && result.failure instanceof CallFailed
        ? result.failure.code
        : result._tag,
    started,
  };
};

test.each([
  { callerBound: true },
  { callerBound: { no: "Everyone gets the same answer." } },
  { callers: "app" },
] as const)(
  "a function that asks who calls is not started while the engine does not say: %j",
  async (asks) => {
    assert.deepEqual(await fromUnsaid({ ...confirm, ...asks }), {
      code: "caller_unanswered",
      started: 0,
    });
  }
);

test("a function that does not ask who calls runs all the same", async () => {
  assert.deepEqual(await fromUnsaid(confirm), { code: "Success", started: 1 });
});
