// A durable work queue on iii's named function queues: `queue::define` sets the delivery policy,
// `engine::queue::enqueue` stores a message, and the consumer is an ordinary served function.
import { Effect, Layer, Option, Schema } from "effect";
import type { Scope } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import type {
  CallFailed,
  EvlogLogger,
  FunctionSpec,
  IIIWorker,
  WireSchema,
} from "iii-effect";

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * `queue::define`'s config, field for field (queue worker 0.22); an unset field takes the worker's
 * default. Left out: `poll_interval_ms` (ignored by the worker) and the RabbitMQ-only priority fields.
 */
export const QueueConfig = Schema.Struct({
  /** Base of the exponential retry delay (default 1000 ms). */
  backoff_ms: Schema.optionalKey(Count),
  /** Messages handled at once (default 10). A message held for an absent consumer takes a slot. */
  concurrency: Schema.optionalKey(Count),
  /** Retries after the first delivery before the dead-letter queue (default 3: four deliveries). */
  max_retries: Schema.optionalKey(Count),
  /** The payload field whose value groups a `fifo` queue; required for `fifo`. */
  message_group_field: Schema.optionalKey(Schema.String),
  /** Deliver again, in the same attempt, a message whose run an engine restart cut (default false). */
  redeliver_on_engine_restart: Schema.optionalKey(Schema.Boolean),
  /** Longest one delivery may run (default 30 min). */
  timeout_ms: Schema.optionalKey(Count),
  /** `fifo` orders deliveries within each group and retries in place (default `standard`). */
  type: Schema.optionalKey(Schema.Literals(["standard", "fifo"])),
});

/** iii's queue worker: define (or redefine) a named function queue. */
export const define = defineFunction({
  description: "Define and start a durable named function queue.",
  id: "queue::define",
  input: Schema.Struct({
    config: Schema.optionalKey(QueueConfig),
    queue: Schema.String,
  }),
  output: Schema.Struct({ changed: Schema.Boolean, queue: Schema.String }),
});

/** iii's queue worker: store one message for a function on a defined queue. */
const enqueueContract = <I>(data: WireSchema<I>) =>
  defineFunction({
    description: "Store a message on a named function queue.",
    id: "engine::queue::enqueue",
    input: Schema.Struct({
      data,
      function_id: Schema.String,
      messageReceiptId: Schema.String,
      queue: Schema.String,
      traceparent: Schema.optionalKey(Schema.String),
    }),
    output: Schema.Struct({ messageReceiptId: Schema.String }),
  });

const TRACE_ID = /^(?!0+$)[0-9a-f]{32}$/u;
const SPAN_ID = /^(?!0+$)[0-9a-f]{16}$/u;

// The queue restores this context on delivery, so the consumer's run joins the producer's trace.
const traceparent = Effect.currentSpan.pipe(
  Effect.option,
  Effect.map((span) =>
    Option.isSome(span) &&
    TRACE_ID.test(span.value.traceId) &&
    SPAN_ID.test(span.value.spanId)
      ? { traceparent: `00-${span.value.traceId}-${span.value.spanId}-01` }
      : {}
  )
);

/** A durable queue of messages for one function. */
export interface WorkQueue<I, O, E> {
  readonly name: string;
  /** The consumer function's contract; a message is its input. */
  readonly contract: FunctionSpec<I, O, E>;
  /**
   * Define the queue with its config, needed once before the first `enqueue` ever. It replaces the
   * whole definition for everyone: a `define` with another config, from any worker, wins until the
   * next one (`consume` defines on every start). A failed `define` may have been applied; sending
   * the same config again is harmless.
   */
  readonly define: Effect.Effect<void, CallFailed, IIIWorker>;
  /**
   * Store a message, encoded with the contract's input schema; returns its receipt id. Once it
   * succeeds the queue worker has journaled it (not fsynced: a crash of the queue worker keeps it,
   * a power loss may not). Nothing retries it: one that fails without an answer (`TIMEOUT`) may
   * have been stored, and enqueueing it again can deliver it twice.
   */
  readonly enqueue: (
    message: I
  ) => Effect.Effect<string, CallFailed, IIIWorker>;
  /** Define the queue and serve its function with `handler`. A failure of the handler is a retry. */
  readonly consume: <R>(
    handler: (message: I) => Effect.Effect<O, E, R>
  ) => Layer.Layer<
    never,
    CallFailed,
    IIIWorker | Exclude<R, EvlogLogger | Scope.Scope>
  >;
}

interface QueueBase {
  /** The queue's name. iii cannot delete a queue definition, so pick names that last. */
  readonly name: string;
  readonly config?: typeof QueueConfig.Type;
}

/** A queue for an existing function's contract. */
export interface ContractQueue<I, O, E> extends QueueBase {
  readonly contract: FunctionSpec<I, O, E>;
}

/** A queue for a new function `id` that takes `payload` and returns nothing. */
export interface PayloadQueue<I, E> extends QueueBase {
  readonly id: string;
  readonly description: string;
  readonly payload: WireSchema<I>;
  readonly error?: WireSchema<E>;
}

const make = <I, O, E>(
  base: QueueBase,
  contract: FunctionSpec<I, O, E>
): WorkQueue<I, O, E> => {
  const { name } = base;
  const defineNow = call(define, {
    queue: name,
    ...(base.config === undefined ? {} : { config: base.config }),
  }).pipe(Effect.asVoid);
  const enqueue = enqueueContract(contract.input);
  return {
    consume: (handler) =>
      // Served first, so messages already held start flowing as soon as the definition is applied.
      Layer.effectDiscard(defineNow).pipe(
        Layer.provideMerge(serve(implement(contract, handler)))
      ),
    contract,
    define: defineNow,
    enqueue: (message) =>
      Effect.gen(function* enqueueMessage() {
        const receipt = yield* Effect.sync(() => crypto.randomUUID());
        const result = yield* call(enqueue, {
          data: message,
          function_id: contract.id,
          messageReceiptId: receipt,
          queue: name,
          ...(yield* traceparent),
        });
        return result.messageReceiptId;
      }),
    name,
  };
};

/**
 * A durable work queue on iii's named function queue `name`, delivering to the function `contract`
 * (or a new function `id` taking `payload`). Delivery is at least once:
 *
 * - a message enqueued while no consumer runs is held until one registers, without spending retries;
 * - a handler failure is a retry with exponential backoff, and after `max_retries` the message goes to
 *   the dead-letter queue (`engine::queue::dlq_messages`, `iii::queue::redrive`), without its error text;
 * - after a crash of the consumer or the queue worker, or a delivery over `timeout_ms`, a message runs
 *   again, possibly while the first run still runs, so handlers must be idempotent;
 * - there is no delayed delivery and no dedup key, and `standard` queues are unordered: order holds only
 *   within one `message_group_field` value of a `fifo` queue.
 *
 * The engine adds `_caller_worker_id` to an object payload; a Struct ignores it.
 */
export function defineQueue<I, O, E = never>(
  options: ContractQueue<I, O, E>
): WorkQueue<I, O, E>;
export function defineQueue<I, E = never>(
  options: PayloadQueue<I, E>
): WorkQueue<I, void, E>;
export function defineQueue<I, O, E>(
  options: ContractQueue<I, O, E> | PayloadQueue<I, E>
): WorkQueue<I, O, E> | WorkQueue<I, void, E> {
  if ("contract" in options) {
    return make(options, options.contract);
  }
  return make(
    options,
    defineFunction({
      description: options.description,
      id: options.id,
      input: options.payload,
      output: Schema.Void,
      ...(options.error === undefined ? {} : { error: options.error }),
    })
  );
}
