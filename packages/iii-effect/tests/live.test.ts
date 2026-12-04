// The live transport (fromClient) against a stand-in SDK that keeps AsyncLocalStorage and
// OpenTelemetry context the way the real one does: who the SDK names as the caller of a call.
import assert from "node:assert/strict";
import { test } from "node:test";

import { context } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  Deferred,
  Duration,
  Effect,
  Fiber,
  FiberSet,
  Layer,
  Schema,
  Stream,
} from "effect";
import type { WideEvent } from "evlog";
import { initLoggerLayer, loggerLayer } from "evlog/effect";

import { call, defineFunction, implement, serve } from "../src/index.ts";
import { fromClient } from "../src/sdk-client.ts";
import { IIIWorker } from "../src/service.ts";
import { tracerLayer } from "../src/tracer.ts";
import { at } from "./events.ts";
import { fakeSdk } from "./fake-sdk.ts";
import type { SeenCall } from "./fake-sdk.ts";

context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());

const Tagged = Schema.Struct({ tag: Schema.String });
const Empty = Schema.Struct({});
const fn = (id: string) =>
  defineFunction({ description: id, id, input: Tagged, output: Empty });

const echo = fn("test::echo");
const relay = defineFunction({
  description: "Waits, then calls test::echo.",
  id: "test::relay",
  input: Schema.Struct({ tag: Schema.String, wait: Schema.Int }),
  output: Empty,
});
const waiter = fn("test::waiter");
const waker = fn("test::waker");
const register = fn("test::register");
const fire = fn("test::fire");
const plain = fn("test::plain");

/** What one tag's handlers share: a wake-up, a callback, a release. */
interface Slot {
  readonly woken: Deferred.Deferred<undefined>;
  readonly released: Deferred.Deferred<undefined>;
  callback?: () => Promise<unknown>;
}
const shared = new Map<string, Slot>();
const slot = (tag: string) =>
  Effect.gen(function* slotFor() {
    const existing = shared.get(tag);
    if (existing !== undefined) {
      return existing;
    }
    const created: Slot = {
      released: yield* Deferred.make<undefined>(),
      woken: yield* Deferred.make<undefined>(),
    };
    shared.set(tag, created);
    return created;
  });

const echoFrom = (tag: string) => Effect.orDie(call(echo, { tag }));

const handlers = (worker: IIIWorker["Service"]) => [
  implement(echo, () => Effect.succeed({})),
  implement(relay, ({ tag, wait }) =>
    Effect.gen(function* relayHandler() {
      // Interleave with the other invocations: timers, yields and a forked fiber.
      yield* Effect.sleep(wait);
      yield* Effect.yieldNow;
      yield* Effect.forkChild(Effect.yieldNow);
      return yield* echoFrom(tag);
    })
  ),
  // Woken by another invocation's Deferred, then calls.
  implement(waiter, ({ tag }) =>
    Effect.gen(function* waiterHandler() {
      yield* Deferred.await((yield* slot(tag)).woken);
      return yield* echoFrom(tag);
    })
  ),
  implement(waker, ({ tag }) =>
    Effect.flatMap(slot(tag), ({ woken }) =>
      Deferred.succeed(woken, undefined)
    ).pipe(Effect.as({}))
  ),
  // Leaves a callback that another invocation runs: a captured context, and a runtime of a
  // FiberSet the handler made. The call it makes belongs to this invocation.
  implement(register, ({ tag }) =>
    Effect.gen(function* registerHandler() {
      const own = yield* slot(tag);
      const captured = yield* Effect.context<IIIWorker>();
      const runtime = yield* FiberSet.makeRuntime<IIIWorker>();
      own.callback = async () => {
        await Effect.runPromiseWith(captured)(echoFrom(`${tag}/context`));
        await Effect.runPromise(
          Fiber.join(runtime(echoFrom(`${tag}/runtime`)))
        );
      };
      yield* Deferred.await(own.released);
      return {};
    })
  ),
  implement(fire, ({ tag }) =>
    Effect.gen(function* fireHandler() {
      const own = yield* slot(tag);
      while (own.callback === undefined) {
        yield* Effect.sleep(1);
      }
      const { callback } = own;
      yield* Effect.promise(callback);
      yield* Deferred.succeed(own.released, undefined);
      return {};
    })
  ),
  // An Effect run afresh from plain code in the handler: no invocation in its context, so the
  // ambient async context decides.
  implement(plain, ({ tag }) =>
    Effect.promise(
      async () =>
        await Effect.runPromise(
          echoFrom(tag).pipe(Effect.provideService(IIIWorker, worker))
        )
    ).pipe(Effect.as({}))
  ),
];

const live = (sdk: ReturnType<typeof fakeSdk>, events: WideEvent[]) => {
  const worker = fromClient(sdk.client, {
    name: "test-worker",
    reconnects: Stream.never,
    shutdownGrace: Duration.zero,
  });
  return serve(...handlers(worker)).pipe(
    Layer.provideMerge(Layer.succeed(IIIWorker, worker)),
    Layer.provideMerge(
      Layer.mergeAll(
        // The worker's tracer, as \`layer\` installs it: an Effect span is the active OpenTelemetry span.
        tracerLayer,
        initLoggerLayer({
          drain: ({ event }) => {
            events.push(event);
          },
          silent: true,
        }),
        loggerLayer()
      )
    )
  );
};

/** Run `calls` from outside, as the engine would, all at once. */
const fromEngine = async (
  calls: readonly { readonly id: string; readonly payload: unknown }[]
) => {
  shared.clear();
  const sdk = fakeSdk();
  const events: WideEvent[] = [];
  const program = Effect.promise(async () => {
    await Promise.all(
      calls.map(
        async ({ id, payload }) =>
          await sdk.client.call({ function_id: id, payload })
      )
    );
  });
  await Effect.runPromise(
    Effect.scoped(Effect.andThen(Layer.build(live(sdk, events)), program))
  );
  return { events, seen: sdk.seen };
};

const tagOf = (seen: SeenCall) => String(at(seen.payload, "tag"));

/** For each echo, the invocation the SDK named as its caller and the one that made it. */
const callers = (seen: readonly SeenCall[], maker: (tag: string) => string) =>
  seen
    .filter((entry) => entry.functionId === echo.id)
    .map((echoed) => {
      const made = seen.find(
        (other) =>
          other.functionId === maker(tagOf(echoed)) &&
          (tagOf(echoed) === tagOf(other) ||
            tagOf(echoed).startsWith(`${tagOf(other)}/`))
      );
      return {
        expected: made?.invocationId,
        named: echoed.callerInvocation,
        sameTrace: echoed.traceId === made?.traceId,
      };
    });

const tags = Array.from({ length: 16 }, (_, index) => `t${index}`);

await test("concurrent invocations each stay the caller of the calls they make", async () => {
  const waits = [3, 3, 3, 3, 1, 1, 5, 5];
  const { seen } = await fromEngine(
    waits.map((wait, index) => ({
      id: relay.id,
      payload: { tag: `r${index}`, wait },
    }))
  );
  const found = callers(seen, () => relay.id);
  assert.equal(found.length, waits.length);
  for (const { expected, named, sameTrace } of found) {
    assert.equal(named, expected);
    assert.ok(sameTrace);
  }
});

await test("an invocation woken by another invocation's Deferred is still the caller", async () => {
  const { seen } = await fromEngine([
    ...tags.map((tag) => ({ id: waiter.id, payload: { tag } })),
    ...tags.toReversed().map((tag) => ({ id: waker.id, payload: { tag } })),
  ]);
  const found = callers(seen, () => waiter.id);
  assert.equal(found.length, tags.length);
  for (const { expected, named, sameTrace } of found) {
    assert.equal(named, expected);
    assert.ok(sameTrace);
  }
});

await test("a callback another invocation runs calls as the invocation that left it", async () => {
  const { seen } = await fromEngine([
    ...tags.map((tag) => ({ id: register.id, payload: { tag } })),
    ...tags.toReversed().map((tag) => ({ id: fire.id, payload: { tag } })),
  ]);
  const found = callers(seen, () => register.id);
  // One through the captured context, one through the runtime, per tag.
  assert.equal(found.length, tags.length * 2);
  for (const { expected, named, sameTrace } of found) {
    assert.equal(named, expected);
    assert.ok(sameTrace);
  }
});

await test("an Effect run afresh inside a handler falls back to the ambient caller", async () => {
  const { seen } = await fromEngine(
    tags.map((tag) => ({ id: plain.id, payload: { tag } }))
  );
  const found = callers(seen, () => plain.id);
  assert.equal(found.length, tags.length);
  for (const { expected, named } of found) {
    assert.equal(named, expected);
  }
});

await test("the wide event's trace id is the trace id of the invocation", async () => {
  const { events, seen } = await fromEngine([
    { id: relay.id, payload: { tag: "one", wait: 1 } },
  ]);
  assert.equal(events.length, 2);
  for (const event of events) {
    const invocation = seen.find(
      (entry) => entry.invocationId === at(event, "iii.invocation")
    );
    assert.ok(invocation !== undefined);
    assert.equal(event.traceId, invocation.traceId);
  }
});

await test("observe passes the source and the observer options on to the SDK", async () => {
  const sdk = fakeSdk();
  const worker = fromClient(sdk.client, {
    name: "test-worker",
    reconnects: Stream.never,
    shutdownGrace: Duration.zero,
  });
  const source = {
    args: { method: "GET", path: "/hello" },
    capture: ["input"] as const,
    function_id: "http::on-request",
  };
  await Effect.runPromise(
    Effect.scoped(
      worker.observe(source, "test::page", {
        id: "page",
        max_in_flight: 1,
        metadata: { from: "test" },
      })
    )
  );
  assert.deepEqual(sdk.observed, [
    {
      options: { id: "page", max_in_flight: 1, metadata: { from: "test" } },
      source: { ...source, capture: ["input"] },
      target: "test::page",
    },
  ]);
});
