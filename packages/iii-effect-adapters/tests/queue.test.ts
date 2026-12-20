// The work queue without an engine: stand-ins for the queue worker's functions record what the
// adapter sends, and the consumer is called the way the queue worker delivers a message.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import type { IIIWorker, TestLayerOptions } from "iii-effect";
import { test } from "vitest";

import { define, defineQueue } from "../src/queue.ts";
import { loseAnswer } from "./support/lost-answer.ts";
import { testWorker } from "./support/test-worker.ts";

class Rejected extends Schema.TaggedError<Rejected>()("Rejected", {
  n: Schema.Int,
}) {}

const Order = Schema.Struct({ at: Schema.Date, n: Schema.Int });

const orders = defineQueue({
  config: { backoff_ms: 100, concurrency: 2, max_retries: 1 },
  description: "Handles an order.",
  error: Rejected,
  id: "test-orders::handle",
  name: "test-orders",
  payload: Order,
});

// Queue definitions are ordinary calls; enqueue is an engine action, not a queue-worker call.
interface Sent {
  readonly define: (typeof define.input.Type)[];
  readonly enqueue: {
    readonly data: unknown;
    readonly function_id: string;
    readonly messageReceiptId: string;
    readonly queue: string;
  }[];
}

const queueWorker = (sent: Sent) =>
  serve(
    implement(define, (input) =>
      Effect.sync(() => {
        sent.define.push(input);
        return { changed: true, queue: input.queue };
      })
    )
  );

// A delivery as the queue worker makes it: the stored JSON, plus the field the engine adds.
const deliver = defineFunction({
  description: "Raw delivery.",
  id: "test-orders::handle",
  input: Schema.Json,
  output: Schema.Json,
});

const run = async <A, E>(
  layer: Layer.Layer<never, unknown, IIIWorker>,
  effect: Effect.Effect<A, E, IIIWorker>,
  intercept?: TestLayerOptions["intercept"]
) => {
  const sent: Sent = { define: [], enqueue: [] };
  const record: NonNullable<TestLayerOptions["intercept"]> = (
    made,
    proceed
  ) => {
    const { action } = made;
    const recorded =
      action === undefined
        ? proceed
        : Effect.sync(() => {
            const messageReceiptId = crypto.randomUUID();
            sent.enqueue.push({
              data: made.payload,
              function_id: made.functionId,
              messageReceiptId,
              queue: action.queue,
            });
            return { messageReceiptId };
          });
    return intercept === undefined ? recorded : intercept(made, recorded);
  };
  const live = layer.pipe(
    Layer.provideMerge(queueWorker(sent)),
    Layer.provideMerge(testWorker({ intercept: record }))
  );
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(live))
  );
  return { result, sent };
};

test("enqueue encodes the consumer input and sends a named queue action", async () => {
  const { result, sent } = await run(
    Layer.empty,
    orders.enqueue({ at: new Date("2026-12-04T10:00:00Z"), n: 7 })
  );
  assert.ok(result._tag === "Success");
  assert.equal(sent.enqueue.length, 1);
  const [stored] = sent.enqueue;
  assert.deepEqual(stored?.data, { at: "2026-12-04T10:00:00.000Z", n: 7 });
  assert.equal(stored?.function_id, "test-orders::handle");
  assert.equal(stored?.queue, "test-orders");
  assert.equal(stored?.messageReceiptId, result.success);
  assert.match(result.success, /^[0-9a-f-]{36}$/u);
});

// The engine stores the message, then its answer is lost: the caller is told TIMEOUT and
// gets no receipt, nothing sends it again, and the queue holds it once.
test("an enqueue or define whose answer was lost fails with TIMEOUT, sent once, and stays applied", async () => {
  const enqueued = loseAnswer(orders.contract.id);
  const lost = await run(
    Layer.empty,
    orders.enqueue({ at: new Date("2026-12-04T10:00:00Z"), n: 7 }),
    enqueued.intercept
  );
  assert.ok(lost.result._tag === "Failure");
  assert.equal(lost.result.failure.code, "TIMEOUT");
  assert.equal(enqueued.seen.lost, 1);
  assert.equal(lost.sent.enqueue.length, 1);
  assert.deepEqual(lost.sent.enqueue[0]?.data, {
    at: "2026-12-04T10:00:00.000Z",
    n: 7,
  });
  const defined = loseAnswer(define.id);
  const unanswered = await run(Layer.empty, orders.define, defined.intercept);
  assert.ok(unanswered.result._tag === "Failure");
  assert.equal(unanswered.result.failure.code, "TIMEOUT");
  assert.equal(unanswered.sent.define.length, 1);
});

test("a malformed enqueue receipt is a typed failure", async () => {
  const { result } = await run(
    Layer.empty,
    orders.enqueue({ at: new Date("2026-12-04T10:00:00Z"), n: 7 }),
    () => Effect.succeed({ messageReceiptId: "" })
  );
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure.code, "invalid_output");
});

test("enqueue returns a receipt without running the consumer inline", async () => {
  const handled: (typeof Order.Type)[] = [];
  const consumer = orders.consume((order) =>
    Effect.sync(() => {
      handled.push(order);
    })
  );
  const { result } = await run(
    consumer,
    orders.enqueue({ at: new Date("2026-12-04T10:00:00Z"), n: 7 })
  );

  assert.ok(result._tag === "Success");
  assert.equal(handled.length, 0);
});

test("consume defines the queue with its config and hands the handler a decoded message", async () => {
  const handled: (typeof Order.Type)[] = [];
  const consumer = orders.consume((order) =>
    Effect.sync(() => {
      handled.push(order);
    })
  );
  const { result, sent } = await run(
    consumer,
    call(deliver, {
      _caller_worker_id: "engine-worker",
      at: "2026-12-04T10:00:00.000Z",
      n: 7,
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(sent.define, [
    {
      config: { backoff_ms: 100, concurrency: 2, max_retries: 1 },
      queue: "test-orders",
    },
  ]);
  assert.equal(handled.length, 1);
  assert.ok(handled[0]?.at instanceof Date);
  assert.deepEqual(handled[0], {
    at: new Date("2026-12-04T10:00:00Z"),
    n: 7,
  });
});

test("a failing handler fails the delivery, so the queue retries it", async () => {
  const consumer = orders.consume((order) => new Rejected({ n: order.n }));
  const { result } = await run(
    consumer,
    call(orders.contract, { at: new Date(), n: 3 })
  );
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof Rejected);
  assert.equal(result.failure.n, 3);
});

test("a queue for an existing contract delivers that contract's input", async () => {
  const contract = defineFunction({
    description: "Ships.",
    id: "test-ship::run",
    input: Schema.Struct({ sku: Schema.String }),
    output: Schema.Struct({ shipped: Schema.Boolean }),
  });
  const ship = defineQueue({ contract, name: "test-ship" });
  const { result, sent } = await run(
    ship.consume(() => Effect.succeed({ shipped: true })),
    Effect.gen(function* shipOne() {
      yield* ship.enqueue({ sku: "a" });
      return yield* call(contract, { sku: "a" });
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { shipped: true });
  assert.deepEqual(sent.define, [{ queue: "test-ship" }]);
  assert.deepEqual(
    sent.enqueue.map((message) => message.data),
    [{ sku: "a" }]
  );
});
