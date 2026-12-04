# What could go upstream

Proposals only: nothing here has been raised with evlog or iii. Each item says what it is, where it would go, and why.

## To evlog

**An `evlog/iii` integration**, next to `evlog/effect`, `evlog/hono` and the other framework integrations. Two parts:

- _A wide event per invocation for plain `iii-sdk` handlers_: a wrapper for `registerFunction` that opens a logger, adds the function id, worker, invocation and caller from `worker.currentInvocation()`, and emits on return or throw. That is what `asWideEvent` in `packages/iii-effect/src/wide-event.ts` does for Effect handlers. Why upstream: it is evlog's job to know where units of work start and end in each framework, and iii is one more framework.
- _An engine drain_: an evlog drain that emits each wide event as an OpenTelemetry log record through `@iii-dev/helpers/observability`, in the event's own trace, so events appear in the iii console beside the trace. That is `engineDrain` in the same file. Why upstream: it sits next to evlog's OTLP adapter and reuses its record shape; every evlog user on iii would want it.

**Name a failure without a message in the pretty output.** A `Schema.TaggedError` with no `message` is recorded correctly on the event (`error: {name: "Nope", message: ""}`), but evlog's pretty console renderer (`normalizeErrorContext`) prints it as "Unknown error". Falling back to the `name` when the message is empty would make it readable. `iii-effect` records the tag as the message itself, so its events are unaffected. Why upstream: only the renderer can fix what it prints.

**Document joining an OpenTelemetry trace.** The Effect page explains `traceparent` for queue messages, but not that Effect's default tracer exports nothing: to make `withLogger`'s span part of a trace another system shows, install `@effect/opentelemetry`'s `OtelTracer.layerGlobal` and parent the unit with `OtelTracer.withSpanContext`. One paragraph on the Effect page.

## To iii

**Let a handler choose its error code.** The Node SDK builds a handler's failure body itself (`handlerErrorBody`): `{ code: "invocation_failed", message, stacktrace }`, whatever was thrown. It ignores the `code` of a thrown error, even an `InvocationError` rethrown from a failed call (a deliver hook keeps it), and it sends the thrown error's stack to the caller. Keeping the code (and an optional structured `data` field) of a thrown `InvocationError` would let typed failures travel without the JSON-in-the-message convention `iii-effect` uses (`src/wire.ts`). Why upstream: only the SDK and the engine's error body can carry it.

**Keep setup messages off stdout.** With OpenTelemetry on, `@iii-dev/helpers` reports its setup with `console.debug` and `console.log` (`[OTel] Traces initialized: engine=<address> …`), so a command-line tool built on the SDK cannot print clean output, and the line names the engine's address. `scripts/call.ts` routes them to stderr and drops the `[OTel]` lines, so the address does not end up in pasted output. Why upstream: only the helpers decide where they write.

**Fix the `Logger` example in `@iii-dev/helpers`.** Its JSDoc says `import { Logger } from 'iii-sdk'`; `iii-sdk` 0.27.1 does not export it. The observability page has it right: `@iii-dev/helpers/observability`.

**Default the OpenTelemetry service name to the worker name.** Without `otel.serviceName` or `OTEL_SERVICE_NAME`, every Node worker reports as `iii-node`, so the console cannot tell workers apart. `iii-effect` sets it to the worker name.

**Let a worker remove its configuration entry.** The engine (0.27.1) has no `configuration::delete`, although `configuration::on-updated` reports `configuration:deleted` and the docs list delete among the changes it reports. An entry goes only by deleting its file on the engine's host, so a test entry, or the entry of a worker that is gone, stays in the console. Why upstream: only the configuration worker owns the store.

**Say when `configuration::ensure` keeps a value the new schema refuses.** `ensure` preserves a stored value without validating it, then `configuration::get` refuses that same value with `SCHEMA_INVALID`, so a worker whose new version narrows a field cannot read its entry at all until someone sets it. An `action: "invalid"` (or the validation error) in the `ensure` response would let the worker say so at start instead of on the first read. `iii-effect` keeps running on the defaults and logs the refusal. Why upstream: only `ensure` sees both the stored value and the new schema at once.

**A form from the schema for entries without a custom form.** `configuration::register` and `ensure` take a JSON Schema with descriptions and defaults, and `configuration::schema` returns it, but the console of engine 0.27 builds no editor from it: a person changes a worker's settings with `configuration::set` or by editing `config/<id>.yaml`. A generic form for any entry that has a schema and no form of its own would make every worker's settings editable where people look for them. Why upstream: only the console renders entries.

**Tie a configuration change to its notice.** A `configuration::set` call and the `configuration::on-updated` invocation it causes are separate traces, and the notice names no caller but `iii-engine`, so a worker's reload cannot point back at the change: following a change takes a time-window search. Carrying the setter's trace context (or its invocation id as the notice's caller) into `on-updated` would make the reload part of the change's trace. `iii-effect` records the notice's invocation id, event type and time on the reload event. Why upstream: only the configuration worker sees both.

**Say how many log records matched.** `engine::logs::list` returns at most 1000 records, reports `total` capped at 1000, and returns nothing for an `offset` past 1000 (0.27.1), so a caller cannot tell a complete answer from a truncated one. A real `total` (or a `truncated` flag) and paging past 1000 would make a time-window search trustworthy; filters on attributes (a business key, `session.*`) would make most of those searches unnecessary. Why upstream: only the engine's log store knows.

**Tell a worker when its connection comes back.** The SDK reconnects and replays registrations and observers by itself but reports neither losing nor regaining the connection; `getConnectionState()` can only be polled. `iii-effect` polls it every 250 ms to re-read settings after a reconnect (the engine restarts by itself for updates, and a change made meanwhile is otherwise missed). An `onConnectionStateChange(listener)` on the client would replace the poll. Why upstream: only the SDK sees the socket.

**Let a call name its caller.** The SDK takes a call's caller from its own `AsyncLocalStorage`, so code launched from a callback another invocation runs (a captured Effect context, a runtime made in a handler) is attributed to the wrong invocation while its trace is right. `iii-effect` takes a Node `AsyncLocalStorage.snapshot()` when an invocation starts, carries it in the Effect context, and runs each call inside it. A `caller` option on `call` (or an exported way to run code in an invocation's context) would make that explicit. Why upstream: only the SDK decides what a call asserts as its caller.

**Report a refused function to the worker.** A `FUNCTION_NAMESPACE_CONFLICT` refusal (another worker exports the id) is logged only to the OpenTelemetry log and leaves the worker connected, so a worker whose functions were all refused looks healthy. `iii-effect` asks `engine::functions::list` after each connection and records a refusal as a failed wide event. A per-function state or an `onRegistrationRejected` hook on the client would replace that. Separately, the SDK treats any refusal code it does not know as fatal; that is the right default, but the message could say to upgrade the SDK. Why upstream: only the SDK receives `registrationrejected`.

**A reload hook without a public function.** To hear about its own entry, a worker must register a function (`<worker>::on-config-change`) as the observer's target. It then shows up in discovery next to the worker's real functions, and every worker has to deny it to agents in `iii-permissions.yaml`. A way to register a function as private (the engine already marks `configuration::on-updated` `private: true`), or an SDK-side `onConfigurationChange(id, callback)`, would remove both. Why upstream: only the SDK and engine decide what discovery lists.

**Docs that disagree with the engine** (0.27.1):

- The configuration page names entries `http`, `state`, `queue`. Under Compose they are `default-http`, `default-state`, and so on (`III_CONFIG_NAME`); a worker reading another's entry has to resolve the id with `<worker>::configuration-id`, as the workers repository's SOP says.
- The configuration page observes `configuration::on-updated` with `capture: ["input"]`; the SOP in the workers repository says `Capture::Output`. Both fire; `iii-effect` uses `input`, which is where the engine's request schema puts `id` and `event_type`.

## Stays here

- **Settings** (`defineSettings`). It is the Effect side of the SOP's "Tier 1" (a cell swapped on every change), built from the pieces above. It needs nothing from iii that 0.27.1 lacks.
- **Contracts, `implement`, `serve`, `call`, `observe`, `runMain`.** An Effect binding for iii is an opinionated layer over the SDK: schema-derived formats, a failure convention, Layer lifecycles. It belongs with the workers that use it until it has proved itself across several of them. If it does, it could become a package of its own (`@iii-dev/effect` or `@effect/iii`), not a change to `iii-sdk`.
- **The failure wire format** (`src/wire.ts`: `iii-effect/failure` and `iii-effect/error` in the message). It is a workaround for the error-code item above and should disappear when that lands.
- **Sessions** (`defineSession`). A wide event for a unit wider than an invocation, kept in iii's state worker. Its shape should settle on real workers before it is proposed to evlog.
- **Cleaned span failures.** `@effect/opentelemetry` records a failed span's error with its stack (`exception.stacktrace`), and Effect adds each span's call site, with the host's absolute paths, in the engine's traces. `iii-effect` wraps the tracer so every span, a handler's own included, records an expected failure by tag and message only and a defect without host paths (`src/tracer.ts`). That is a choice about what this repository exports, not a defect in the tracer.
- **Caller attribution.** Effect 4.2 restores each fiber's Node async context when it resumes, which covers a handler's own fibers, but not an Effect launched from a callback another invocation runs. `iii-effect` carries the invocation explicitly (see "Let a call name its caller" above); `tests/live.test.ts` holds both paths under concurrency.
