# What could go upstream

Proposals only: nothing here has been raised with evlog or iii. Each item says what it is, where it would go, and why.

## To evlog

**An `evlog/iii` integration**, next to `evlog/effect`, `evlog/hono` and the other framework integrations. Two parts:

- _A wide event per invocation for plain `iii-sdk` handlers_: a wrapper for `registerFunction` that opens a logger, adds the function id, worker, invocation and caller from `worker.currentInvocation()`, and emits on return or throw. That is what `asWideEvent` in `packages/iii-effect/src/wide-event.ts` does for Effect handlers. Why upstream: it is evlog's job to know where units of work start and end in each framework, and iii is one more framework.
- _An engine drain_: an evlog drain that emits each wide event as an OpenTelemetry log record through `@iii-dev/helpers/observability`, in the event's own trace, so events appear in the iii console beside the trace. That is `engineDrain` in the same file. Why upstream: it sits next to evlog's OTLP adapter and reuses its record shape; every evlog user on iii would want it.

**Name a failure without a message.** evlog's Effect integration records a failure value that is an `Error` as is. A `Schema.TaggedError` with no `message` field then shows as "Unknown error". Falling back to the `_tag` when the message is empty would make typed failures readable without each class overriding `message`. Why upstream: the fix belongs in `recordCause`, where the failure is turned into an `Error`.

**Document joining an OpenTelemetry trace.** The Effect page explains `traceparent` for queue messages, but not that Effect's default tracer exports nothing: to make `withLogger`'s span part of a trace another system shows, install `@effect/opentelemetry`'s `OtelTracer.layerGlobal` and parent the unit with `OtelTracer.withSpanContext`. One paragraph on the Effect page.

## To iii

**Let a handler choose its error code.** A handler's failure reaches the caller as `invocation_failed`, whatever it threw: `handlerErrorBody` in the Node SDK ignores the `code` of a thrown error, even an `InvocationError` rethrown from a failed call, while a deliver hook keeps it. Keeping the code (and an optional structured `data` field) of a thrown `InvocationError` would let typed failures travel without the JSON-in-the-message convention `iii-effect` uses. Why upstream: only the SDK and the engine's error body can carry it.

**Export a way to run code in an invocation's context.** The SDK keeps the current invocation in an `AsyncLocalStorage` it does not export (`runInContext`). Runtimes with their own scheduler, Effect among them, cannot rely on Node carrying that storage between their steps, so a call made from a handler can lose its caller. `iii-effect` captures `AsyncLocalStorage.snapshot()` when the handler starts and runs each `call` inside it. A public `worker.runInInvocation(context, fn)` would make that explicit. Why upstream: only the SDK owns that storage.

**Fix the `Logger` example in `@iii-dev/helpers`.** Its JSDoc says `import { Logger } from 'iii-sdk'`; `iii-sdk` 0.27.1 does not export it. The observability page has it right: `@iii-dev/helpers/observability`.

**Default the OpenTelemetry service name to the worker name.** Without `otel.serviceName` or `OTEL_SERVICE_NAME`, every Node worker reports as `iii-node`, so the console cannot tell workers apart. `iii-effect` sets it to the worker name.

## Stays here

- **Contracts, `implement`, `serve`, `call`, `observe`, `runMain`.** An Effect binding for iii is an opinionated layer over the SDK: schema-derived formats, a failure convention, Layer lifecycles. It belongs with the workers that use it until it has proved itself across several of them. If it does, it could become a package of its own (`@iii-dev/effect` or `@effect/iii`), not a change to `iii-sdk`.
- **The failure wire format** (`iii-effect/failure` in the message). It is a workaround for the error-code item above and should disappear when that lands.
