import assert from "node:assert/strict";

import { Duration, Effect, Schema, Stream } from "effect";
import { test } from "vitest";

import { enqueue } from "../src/call.ts";
import { defineFunction } from "../src/contract.ts";
import type { SdkClient } from "../src/sdk-client.ts";
import { fromClient } from "../src/sdk-client.ts";
import type { Invocation } from "../src/service.ts";
import { IIIWorker } from "../src/service.ts";
import { fakeSdk } from "./fake-sdk.ts";

test("enqueue forwards a named queue action and its namespace to the SDK", async () => {
  const fake = fakeSdk({
    builtins: { "orders::ship": () => ({ messageReceiptId: "receipt-1" }) },
  });
  const sent: Parameters<SdkClient["call"]>[0][] = [];
  const client: SdkClient = {
    ...fake.client,
    call: async (request) => {
      sent.push(request);
      return await fake.client.call(request);
    },
  };
  const worker = fromClient(client, {
    name: "test-worker",
    reconnects: Stream.never,
    shutdownGrace: Duration.zero,
  });

  const ship = defineFunction({
    id: "orders::ship",
    description: "Ship an order.",
    input: Schema.Struct({ id: Schema.String }),
    output: Schema.Boolean,
  });
  const receipt = await Effect.runPromise(
    enqueue(ship, { id: "order-1" }, "tenant-orders", {
      metadata: { requestId: "request-1" },
      namespace: "tenant",
      timeout: Duration.seconds(10),
    }).pipe(Effect.provideService(IIIWorker, worker))
  );

  assert.equal(receipt, "receipt-1");
  assert.equal(sent.length, 1);
  const [first] = sent;
  assert.ok(first);
  const { timeoutMs, ...routed } = first;
  assert.ok(timeoutMs !== undefined && timeoutMs > 0 && timeoutMs <= 10_000);
  assert.deepEqual(routed, {
    action: { queue: "tenant-orders", type: "enqueue" },
    function_id: "orders::ship",
    metadata: { requestId: "request-1" },
    namespace: "tenant",
    payload: { id: "order-1" },
  });
});

/** What a worker in `namespace` makes of a call from `outside`, and what it asked the engine. */
const recognising = async (
  outside: { readonly worker_id?: string; readonly worker_name?: string },
  namespace?: string,
  payload: Record<string, string> = {}
) => {
  const asked: string[] = [];
  const connections = [
    { id: "c-1", name: "billing", namespace: "default" },
    { id: "c-9", name: "billing", namespace: "team-b" },
  ];
  const fake = fakeSdk({
    builtins: {
      "engine::workers::info": () => {
        asked.push("info");
        return { worker: connections[0] };
      },
      "engine::workers::list": () => {
        asked.push("list");
        return { workers: connections };
      },
    },
    outside,
  });
  // What the SDK keeps on its client beside its public types.
  const client = { ...fake.client, connectionEpoch: 1, workerId: "c-own" };
  const worker = fromClient(client, {
    name: "shop",
    namespace,
    reconnects: Stream.never,
    shutdownGrace: Duration.zero,
  });
  const seen: (Invocation | undefined)[] = [];
  await Effect.runPromise(
    Effect.gen(function* serving() {
      yield* worker.register(
        "shop::ask",
        async (_payload, { invocation }) => {
          seen.push(invocation);
          return await Promise.resolve(null);
        },
        { description: "Asks.", request_format: {}, response_format: {} }
      );
      yield* Effect.promise(
        async () => await client.call({ function_id: "shop::ask", payload })
      );
    }).pipe(Effect.scoped)
  );
  const [invocation] = seen;
  assert.ok(invocation?.recognised !== undefined);
  assert.equal(invocation.connection, outside.worker_id);
  assert.ok(invocation.unnamed !== undefined);
  assert.deepEqual(
    asked,
    [],
    "nothing is asked before a handler wants to know"
  );
  return {
    asked,
    found: await (outside.worker_name === undefined
      ? Effect.runPromise(invocation.unnamed)
      : Effect.runPromise(invocation.recognised)),
  };
};

test("an invocation's caller is recognised by the connection the SDK reports", async () => {
  assert.deepEqual(
    await recognising({ worker_id: "c-1", worker_name: "billing" }),
    { asked: ["list"], found: "recognised" }
  );
  assert.deepEqual(
    await recognising({ worker_id: "c-9", worker_name: "billing" }),
    { asked: ["list"], found: "elsewhere" }
  );
  assert.deepEqual(await recognising({ worker_name: "billing" }), {
    asked: [],
    found: "unidentified",
  });
});

test("the namespace callers are compared with is the worker's own", async () => {
  assert.deepEqual(
    await recognising({ worker_id: "c-9", worker_name: "billing" }, "team-b"),
    { asked: ["list"], found: "recognised" }
  );
});

test("a worker's call of its own function asks the engine nothing", async () => {
  assert.deepEqual(
    await recognising({ worker_id: "c-own", worker_name: "shop" }),
    { asked: [], found: "recognised" }
  );
});

test("a call without its caller's name is looked up by the connection the engine says it came from, never by its payload", async () => {
  const claimed = { _caller_worker_id: "c-1", worker_id: "c-1" };
  assert.deepEqual(
    await recognising({ worker_id: "c-9" }, undefined, claimed),
    {
      asked: ["list"],
      found: { name: "billing", recognition: "elsewhere" },
    }
  );
  assert.deepEqual(await recognising({}, undefined, claimed), {
    asked: [],
    found: { name: undefined, recognition: "unidentified" },
  });
});
