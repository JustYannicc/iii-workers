import assert from "node:assert/strict";

import { Duration, Effect, Schema, Stream } from "effect";
import { test } from "vitest";

import { enqueue } from "../src/call.ts";
import { defineFunction } from "../src/contract.ts";
import type { SdkClient } from "../src/sdk-client.ts";
import { fromClient } from "../src/sdk-client.ts";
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
