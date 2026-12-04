# iii-effect

Write iii workers in [Effect](https://effect.website) 4, with one [evlog](https://evlog.dev) wide event per function invocation. Every worker in this repository uses it; [`workers/hello`](../../workers/hello) is the example to copy.

## A worker in four steps

```ts
import { Effect, Layer, Schema } from "effect";
import {
  call,
  defineFunction,
  EvlogLogger,
  implement,
  layer,
  runMain,
  serve,
} from "iii-effect";

// 1. The contract: id, typed input, output and failure. Callers import it too.
class OutOfStock extends Schema.TaggedError<OutOfStock>()("OutOfStock", {
  sku: Schema.String,
}) {}

export const reserve = defineFunction({
  id: "shop::reserve",
  description: "Reserves stock for an order.",
  input: Schema.Struct({ sku: Schema.String, quantity: Schema.Int }),
  output: Schema.Struct({ reservation: Schema.String }),
  error: OutOfStock,
});

// 2. The handler: input arrives decoded, fields go on the invocation's wide event.
const reserveLive = implement(reserve, ({ sku, quantity }) =>
  Effect.gen(function* () {
    const log = yield* EvlogLogger;
    log.set({ order: { sku, quantity } });
    // `pricing` is another worker's contract, imported from it: typed result, typed failures.
    const price = yield* call(pricing, { sku });
    log.set({ order: { price: price.amount } });
    return { reservation: `r-${sku}` };
  })
);

// 3. The worker: a scoped connection to the engine in III_URL.
const worker = layer({
  name: "signalbox-shop",
  description: "Reserves stock.",
});

// 4. Serve until SIGINT or SIGTERM.
runMain(serve(reserveLive).pipe(Layer.provide(worker)));
```

## Exports

| Export | What it is |
| --- | --- |
| `defineFunction` | A function's contract. `request_format` and `response_format` are derived from its schemas. |
| `implement` | Pairs a contract with an Effect handler. |
| `serve` | A Layer that registers implementations for as long as it lives. |
| `layer` | The worker connection, tracing and wide events, as one scoped Layer. |
| `runMain` | Runs a Layer until SIGINT or SIGTERM, then closes it. |
| `call` | Calls a function by its contract: `Effect<Output, Failure \| CallFailed, IIIWorker>`. |
| `observe` | Runs a target on every call of a source while the scope lives; disposes the observer after. |
| `EvlogLogger`, `useLogger` | The current invocation's wide event (re-exported from `evlog/effect`). |
| `IIIWorker` | The connected SDK client, for anything the exports above do not cover. |
| `CallFailed`, `InvalidInput`, `ObserveFailed` | The failures the integration adds. |

## What happens on each invocation

1. The SDK opens its `execute <function>` span and calls the handler.
2. The payload is decoded with the input schema's JSON codec. A mismatch fails the call with `invalid input for <id>: <reason>` before the handler runs.
3. The handler runs as an Effect in a span named after the function, a child of the SDK's span, so `Effect.withSpan` and `call` spans land in the trace the engine shows.
4. evlog's `withLogger` makes the invocation one wide event. The integration adds `iii.function`, `iii.worker`, `iii.invocation`, `iii.caller.{worker,function,invocation}` (where the engine provides them), `outcome` (`success`, `failure`, `interrupted`) and, for a typed failure, `failure` (its `_tag`). evlog adds `traceId`, `spanId`, `parentSpanId`, `durationMs` and the error. `Effect.log*` inside the handler lands on the same event.
5. The result is encoded with the output schema; a result that breaks it is a defect.

## Failures

The engine passes every handler failure to the caller as `{ code: "invocation_failed", message }` and drops any other field, so:

- a **typed failure** travels as JSON in the message under `iii-effect/failure`, encoded with the contract's `error` schema. `call` decodes it back into the same class; a caller without this package sees readable JSON.
- **invalid input**, **defects** and **interruption** fail the call with a plain message.
- anything the engine reports (`TIMEOUT`, `function_not_found`, `FORBIDDEN`) reaches `call` as `CallFailed` with that code.

Expected failures go out without a stack trace. Declare a handler's failures with `error:` in the contract; a handler with no `error` schema cannot fail with a typed error.

## Where wide events go

Each wide event is an OpenTelemetry log record sent through the SDK's own exporter to the engine: the whole event as JSON in the body, its fields as dotted attributes (`iii.function`, `outcome`, `greeting.name`), and the invocation's trace and span ids on the record. The engine stores it next to the trace:

```sh
pnpm call engine::logs::list '{"trace_id":"<trace id>"}'   # the wide events of one call chain
pnpm call engine::traces::tree '{"trace_id":"<trace id>"}' # the spans of the same chain
```

The iii console shows the events beside the trace they belong to. evlog also prints each event in the worker's own output (pretty in development, JSON lines in production). With `OTEL_ENABLED=false` there is no exporter, and that output is the only copy.

## Why one package

The wide event's lifetime is the invocation's lifetime, which this package owns: splitting evlog into a second package would need a public per-invocation hook with a single user. The evlog part lives in `src/wide-event.ts` so it can move into an upstream `evlog/iii` without touching the rest. See [docs/upstream.md](../../docs/upstream.md).

## Files

| File | For |
| --- | --- |
| `src/fn.ts` | Contracts, schema-to-format derivation, the failure wire format |
| `src/worker.ts` | The connection layer, `serve`, `call`, `observe`, `runMain` |
| `src/wide-event.ts` | The per-invocation wide event and the engine drain |
| `src/errors.ts` | `CallFailed`, `InvalidInput`, `ObserveFailed` |
| `tests/` | Format derivation, failure mapping and `serve`/`call` against a stand-in client, no engine needed |
