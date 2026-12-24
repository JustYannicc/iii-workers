// Whether the engine took a worker's functions: a refusal is one failed event, and a function
// held under the name III_WORKER_NAME gives this process is its own, not a refusal.
import assert from "node:assert/strict";

import {
  ConfigProvider,
  Duration,
  Effect,
  Layer,
  Schema,
  Stream,
} from "effect";
import type { WideEvent } from "evlog";
import { initLoggerLayer, loggerLayer } from "evlog/effect";
import { test } from "vitest";

import { defineFunction, implement, serve } from "../src/index.ts";
import { fromClient } from "../src/sdk-client.ts";
import { IIIWorker } from "../src/service.ts";
import { at } from "./events.ts";
import { fakeSdk } from "./fake-sdk.ts";
import { settle } from "./sessions.ts";

const ping = defineFunction({
  description: "Answers.",
  id: "test::ping",
  input: Schema.Struct({}),
  output: Schema.Struct({}),
});

/** A second function under the worker's own name. */
const pong = defineFunction({
  description: "Answers too.",
  id: "test::pong",
  input: Schema.Struct({}),
  output: Schema.Struct({}),
});

/** A function outside the worker's own name, as a stock layer's slot is. */
const slot = defineFunction({
  description: "Fills a slot.",
  id: "slot::fill",
  input: Schema.Struct({}),
  output: Schema.Struct({}),
});

const Asked = Schema.Struct({
  include_internal: Schema.Literal(true),
  prefix: Schema.String,
});

/**
 * Serve test::ping, test::pong and slot::fill as `test-worker` on an engine that says `owner` holds them, call
 * test::ping once, and return every wide event the worker left and what it asked the engine's
 * list for.
 */
const served = async (owner: string, env: Record<string, string> = {}) => {
  const events: WideEvent[] = [];
  const asked: string[] = [];
  const sdk = fakeSdk({
    builtins: {
      // Internal functions, the worker's own hooks among them, are listed only when asked for.
      "engine::functions::list": (payload) => {
        const { prefix } = Schema.decodeUnknownSync(Asked)(payload);
        asked.push(prefix);
        return {
          functions: [ping.id, pong.id, slot.id, "neighbour::act"].flatMap(
            (function_id) =>
              function_id.startsWith(prefix)
                ? [{ function_id, worker_name: owner }]
                : []
          ),
        };
      },
    },
  });
  const layer = serve(
    implement(ping, () => Effect.succeed({})),
    implement(pong, () => Effect.succeed({})),
    implement(slot, () => Effect.succeed({}))
  ).pipe(
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
    Layer.provideMerge(
      Layer.succeed(
        IIIWorker,
        fromClient(sdk.client, {
          name: "test-worker",
          reconnects: Stream.never,
          shutdownGrace: Duration.zero,
        })
      )
    ),
    Layer.provideMerge(
      Layer.mergeAll(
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
  await Effect.runPromise(
    Effect.scoped(
      Layer.build(layer).pipe(
        Effect.andThen(settle),
        Effect.andThen(
          Effect.promise(
            async () =>
              await sdk.client.call({ function_id: ping.id, payload: {} })
          )
        ),
        Effect.andThen(settle)
      )
    )
  );
  return { asked, events };
};

const refusals = async (owner: string, env: Record<string, string> = {}) => {
  const { events } = await served(owner, env);
  return events.filter((event) => event.failure === "FunctionsRefused");
};

test("the engine is asked only for ids that start as the worker's own do, once for each start", async () => {
  const { asked } = await served("test-worker");
  assert.deepEqual(asked, ["test", "slot"]);
});

// One rule for every way a worker gets its name: the engine knows a process by a non-empty
// III_WORKER_NAME, else by the name the worker gives itself. A function held under that name is
// the worker's own; held under any other, it was refused.

test("plain name: a function held under the worker's own name is its own", async () => {
  const own = await refusals("test-worker");
  assert.equal(own.length, 0);
});

test("plain name: a function another worker holds is a refusal", async () => {
  const other = await refusals("someone-else");
  assert.equal(other.length, 1);
  assert.deepEqual(other[0]?.iii, {
    refused: ["test::ping", "test::pong", "slot::fill"],
    worker: "test-worker",
  });
});

test("III_WORKER_NAME: a function held under the name it gives this process is its own", async () => {
  // A second copy run beside the first, named by hand.
  const own = await refusals("test-worker-b", {
    III_WORKER_NAME: "test-worker-b",
  });
  assert.equal(own.length, 0);
});

test("III_WORKER_NAME: an empty one names nothing, the worker's own name stands", async () => {
  const own = await refusals("test-worker", { III_WORKER_NAME: "" });
  assert.equal(own.length, 0);
  const other = await refusals("someone-else", { III_WORKER_NAME: "  " });
  assert.equal(other.length, 1);
});

// What Compose sets for the container `ping` of a worker whose package is `test-worker`.
const COMPOSE = {
  III_COMPOSE_NAMESPACE: "default",
  III_CONFIG_NAME: "default-ping",
  III_NAMESPACE: "default",
  III_WORKER_NAME: "ping",
};

test("under Compose: functions held under the container's name are the worker's own", async () => {
  const own = await refusals("ping", COMPOSE);
  assert.equal(own.length, 0);
});

test("under Compose: the package name is then another process, and a refusal", async () => {
  // A copy started by hand under the package name holds the function: this one was refused.
  const other = await refusals("test-worker", COMPOSE);
  assert.equal(other.length, 1);
});

test("under Compose: events name the worker as the engine does, the container", async () => {
  // A search by the name the engine shows (and callers' iii.caller.worker carry) finds them;
  // `service` keeps the package name.
  const { events } = await served("someone-else", COMPOSE);
  const call = events.find((event) => event.action === ping.id);
  assert.equal(at(call, "iii.worker"), "ping");
  const refusal = events.find((event) => event.failure === "FunctionsRefused");
  assert.equal(at(refusal, "iii.worker"), "ping");
});

test("without III_WORKER_NAME: events name the worker by its own name", async () => {
  const { events } = await served("test-worker");
  const call = events.find((event) => event.action === ping.id);
  assert.equal(at(call, "iii.worker"), "test-worker");
});
