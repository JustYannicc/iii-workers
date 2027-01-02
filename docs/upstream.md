# Upstream ledger

What we would change in other people's software so that ours works, and what we keep. Every entry below is one change, with one status line under its heading:

- **filed**: a pull request or issue is open or closed upstream; the line links it and gives its state.
- **pr**: we have, or can write, the change; it goes out as a pull request with working code and tests their maintainers can merge as it stands, never a spec or a proposal on its own and never a draft. A change too big for one review goes out as its smallest complete piece, then the next.
- **issue**: only where we cannot write the patch: the code is not public, or the decision is theirs before any code makes sense. It goes out with the evidence and the exact change asked for.
- **ours**: not upstream, with the reason. Our service workers, our guard and the Effect layer are ours to publish.
- **withdrawn**: no longer true, done upstream since, or a duplicate of another entry.

An entry marked _security_ describes a way to read or change what one should not. It never goes into a public pull request or issue with a recipe: iii has no security policy and private reporting is off on both repositories, so those wait for a private channel (the only address iii publishes is its team address) or go out as a neutral change that does not describe the weakness.

Every entry was checked against iii `ba3b5fe` (0.28.0-rc.4), iii-hq/workers `50b5ade`, evlog `11890d1` (and `v3` `09e9bcd`) and Effect-TS/effect `e9c5f23` (effect 4.2.1; Effect 4 moved there from the archived effect-smol), and against each repository's open and closed issues and pull requests. Versions in an entry are the versions at those heads unless it says otherwise. This file explains the changes that need explaining. GitHub has the full list of our pull requests, with their current state: [iii-hq/iii](https://github.com/iii-hq/iii/pulls?q=is%3Apr+author%3AJustYannicc) and [iii-hq/workers](https://github.com/iii-hq/workers/pulls?q=is%3Apr+author%3AJustYannicc). Look there too before building something for iii. `pnpm upstream` prints how many entries have each status and every filing with its state; CI runs `pnpm upstream --check`, which validates each entry's status line.

## To evlog

### An `evlog/iii` integration

Status: **ours**. A package on evlog's public API, at the maintainer's request ([evloghq/evlog#1346](https://github.com/evloghq/evlog/pull/1346)): [JustYannicc/evlog-iii](https://github.com/JustYannicc/evlog-iii), `@justyannicc/evlog-iii`.

For people who write plain `iii-sdk` handlers with no Effect: a wrapper over `registerFunction` that opens a logger per invocation, adds the function id, invocation and caller from `iii.currentInvocation()`, and emits on return or throw (through `defineFrameworkIntegration` from `evlog/toolkit`), with `useLogger()` backed by `AsyncLocalStorage`; and a drain (`createIIIDrain`) that sends each wide event to the engine's own `engine::log::*` function for its level through the worker's client, in the event's own trace, so events show in iii's console beside the trace whether or not the worker runs OpenTelemetry. The engine stamps the time it receives a record and has no `fatal`, so the event's own `timestamp` and `level` go in the record's data. An option (`mode: 'opentelemetry'`) emits through the SDK's OpenTelemetry logger instead (`getLogger()` of `@iii-dev/helpers/observability`). The SDK keeps the worker name private, so the integration takes it as an option. `asWideEvent` in `packages/iii-effect/src/wide-event.ts` and `engineDrain` in `packages/iii-effect/src/event-record.ts` are the working version for Effect, on the `engine::log::*` route only; once the package exists, they move to it. Everything it needs is public in `evlog/toolkit` (evlog 2.39.0) except a flush of the drain pipelines before an explicit shutdown, which evlog exports since [Export a flush for integrations from `evlog/toolkit`](#export-a-flush-for-integrations-from-evlogtoolkit); until a release has it, the package flushes only the drain passed to `withEvlog()`.

### Export a flush for integrations from `evlog/toolkit`

Status: **withdrawn**. Done upstream: [evloghq/evlog#1360](https://github.com/evloghq/evlog/pull/1360), merged as `c1edad2`.

An integration that closes its framework's connection itself has to flush evlog's drain pipelines first, or what they hold is lost. The integrations inside evlog do it with `flushPendingDrains` (`shared/shutdown.ts`: Fastify's `onClose`, NestJS's `onApplicationShutdown`, Nitro's `close`), which `evlog/toolkit` does not export, so a package outside evlog can flush only the drain it was handed, not the pipelines `initLogger` set up. evlog's own SIGTERM, SIGINT and `beforeExit` handlers flush on their own, so only a programmatic shutdown is affected. Exporting a flush from `evlog/toolkit` closes it.

### Name a failure without a message in the pretty output

Status: **filed** [evloghq/evlog#1298](https://github.com/evloghq/evlog/pull/1298), merged as `e309a3c`, released in evlog 2.40.1.

A tagged error with no `message` is recorded correctly on the event, but the pretty renderer prints "Unknown error": `pickString` rejects an empty string (`pretty-error.ts:104-108`) and the entry prints only the message, never the name (`:428-431`). Falling back to the name, or printing `name: message`, makes it readable. Same code on `v3`.

### Document joining an OpenTelemetry trace from Effect

Status: **pr** to evloghq/evlog (`apps/docs/content/4.integrate/frameworks/17.effect.md`; docs only).

The Effect page documents `traceparent` for `withLogger` but not that Effect's default tracer exports nothing: to make `withLogger`'s span part of a trace another system shows, install `@effect/opentelemetry`'s `layerGlobalTracer` and parent the unit with `OtelTracer.withSpanContext`. One paragraph.

### Carry log spans onto the wide event

Status: **pr** to evloghq/evlog (`packages/evlog/src/effect`, with a test).

`loggerLayer` (evlog 2.39.0) records a line's message and `CurrentLogAnnotations` but not its log spans, so `Effect.withLogSpan` leaves nothing on the wide event, while Effect's own logger prints `label=12ms` (`iii-effect-adapters/tests/map-observability-logs.test.ts`). Reading `References.CurrentLogSpans` from the fiber in `record` and adding `spans: { [label]: elapsedMs }` to the line is enough: the engine stores a log record's attributes whatever they are.

## To iii: what a typed SDK needs from the Node SDK

`packages/iii-effect`, `iii-effect-adapters` and `iii-effect-workflow` run Effect on iii. Everything in this section exists because the Node SDK or `@iii-dev/helpers` left them a workaround; each entry names the workaround that goes when the change lands. Four of them are places where Node is behind iii's Rust, Go, Python or browser SDKs. The SDKs live in iii-hq/iii under `sdk/packages/`; a change to public SDK API is one iii's `AGENTS.md` asks contributors to raise first, so those open with a short issue and follow with the pull request.

### Let a handler choose its error code

Status: **filed** [iii-hq/iii#2734](https://github.com/iii-hq/iii/pull/2734), merged as `c93f222`.

The Node and Python SDKs preserve the code of an `InvocationError` thrown by a handler. Released in 0.28.1; 0.28.0 still returns `invocation_failed`.

A code alone cannot carry a typed failure's fields. [The wire tests](../packages/iii-effect/tests/wire.test.ts) round-trip a failure with its numeric limit using the JSON envelope in `iii-effect`. [iii-hq/iii#2749](https://github.com/iii-hq/iii/pull/2749) added optional JSON `error.details` to `feat/effects`. The envelope remains necessary until the engine and SDKs in use can carry those fields end to end.

### Say which namespace an invocation runs in

Status: **pr** to iii-hq/iii (`sdk/packages/node/iii/src/iii.ts`, the invocation context).

`currentInvocation()` gives a handler its function, invocation id, caller and activation, not the namespace the engine routed the call to. A function that asks another worker about its own call cannot say which namespace that is: [`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval) asks approval-gate for the receipt of a held call, which the gate keeps per namespace, so a spending function served in a named namespace is always refused. A `namespace` on the invocation context would let it pass the right one.

### Tell a worker when its connection comes back

Status: **pr** to iii-hq/iii (`sdk/packages/node/iii/src/iii.ts`, `types.ts`), opened with a short issue first: it adds public API.

The Node SDK reconnects and replays registrations by itself but reports neither losing nor regaining the connection; `getConnectionState()` can only be polled (`iii.ts:2149-2153`). The browser SDK has `addConnectionStateListener` (`iii-browser/src/iii.ts:2046-2070`), Python got it in #1956 and Go in #2399 and #2452. The same function in Node (current state first, then every change, returning an unsubscribe) removes `iii-effect`'s 250 ms poll in `src/connection.ts`, which re-reads settings and lets `events` catch up on logs after a reconnect.

### Report a refused function to the worker

Status: **pr** to iii-hq/iii (`sdk/packages/node/iii/src/iii.ts`), opened with a short issue first: it adds public API.

The Node SDK tells the function's observer machinery about `FUNCTION_NAMESPACE_CONFLICT`, logs a warning and keeps the worker connected. The worker needs a public way to learn which registration failed. [The ownership check](../packages/iii-effect/src/ownership.ts) reports an ID listed under another worker but accepts a missing ID. That check alone cannot demonstrate delivery of a refusal event.

### The first call on a new connection arrives without its caller's name

Status: **pr** to iii-hq/iii (engine), once checked on the current release.

A call a worker makes within milliseconds of connecting arrives with `caller = { worker_id }` and no `worker_name`. The Node SDK sends the name in an `engine::workers::register` call when the socket opens, then flushes its queued calls at once. The engine holds a new connection's registrations until that register call resolves (`NamespaceState`, `begin_namespace_resolution` in `engine/src/engine/mod.rs`), but dispatches its invocations at once. `InvocationCtx::from_connection` (`engine/src/observer/context.rs`) stamps `worker_name` from the registry entry, which has no name yet.

[The connection tests](../packages/iii-effect/tests/connection-name.test.ts) use a fake engine that delays the name until the test releases it. They cover the first call with and without the gate and the wait after a reconnect.

Measured on iii 0.27.1 with Node `iii-sdk` 0.27.1, 30 fresh connections per case:

| When the first call went | Arrived without a name |
| --- | --: |
| Queued before the socket opened | 14 |
| Right after it opened | 2 |
| 10 ms or 100 ms later | 0 |
| After one round trip, or once `engine::workers::list` showed the name | 0 |

The second call was always named, and `iii call` was named 40 times out of 40. Anything that refuses a call by its caller's name refuses a legitimate early call after every connect or reconnect.

The fix: dispatch a connection's invocations behind its pending register call, as its registrations already are, or stamp the name when the call is delivered. The SDK cannot wait on its own, because it sends the register call without asking for an answer. Until then `iii-effect` holds a worker's outbound calls, at start and after every reconnect, until `engine::workers::list` shows the connection's name, at most 3 seconds once the connection is open (`packages/iii-effect/src/connection-name.ts`, which reads the SDK's private `workerId` and `connectionEpoch`).

### Let a call name its caller

Status: **pr** to iii-hq/iii (`sdk/packages/node/iii`): export a way to capture an invocation's context and run code in it; the description names the shape and offers theirs.

The SDK takes a call's caller from a private `AsyncLocalStorage` (`invocation-context.ts:23-31`; `runInContext` is not exported), so code launched from a callback another invocation runs is attributed to the wrong invocation while its trace is right. `iii-effect` snapshots the context when an invocation starts and runs each call inside it (`src/sdk-client.ts`). A public way to capture and re-enter an invocation's context is easier to accept than a free `caller` option, which would let code claim any caller.

### Bound what waits while the connection is down

Status: **pr** to iii-hq/iii (`sdk/packages/node/iii/src/iii.ts`).

While the socket is closed, `sendMessage` pushes every message onto `messagesToSend` (`iii.ts:2459`), with no limit, and sends them all when the connection is back (`:2329`). A worker that keeps working through a long outage, sending a void call per event or per log line, grows it until the process runs out of memory. A limit (an option, with a default) that drops the oldest void calls and counts what it dropped bounds it; calls that wait for an answer are unaffected. `iii-effect`'s drain caps what it hands over per outage (`OUTAGE_LIMIT` in `packages/iii-effect/src/event-record.ts`) until then.

### Fail calls in flight when the connection drops

Status: **pr** to iii-hq/iii, Node SDK first (`iii.ts` close handler rejects pending calls with `connection_lost`), the other SDKs as their own pull requests after it.

A call in flight when the engine died returned only after its full timeout (`TIMEOUT` after 60004 ms, 0.27.1), while a call whose callee's worker was killed failed within milliseconds. The socket close handler schedules a reconnect and leaves pending calls waiting (`iii.ts:2269-2281`); only `shutdown` rejects them. The Rust, Python and Go SDKs do the same. Rejecting them at once with a distinct code (`connection_lost`) lets a caller retry or give up knowing the outcome is unknown. Related: #2640, #1927.

[The session tests](../packages/iii-effect/tests/session-faults.test.ts) model writes that took effect before their replies were lost. They illustrate why a disconnect leaves the outcome uncertain. They do not exercise a live socket disconnect.

### Keep a function's payloads out of traces

Status: **filed** [iii-hq/iii#2744](https://github.com/iii-hq/iii/pull/2744), merged as `e2d9ad6`, in 0.28.2.

The pull request lets a function in the Rust, Node, Python and Go SDKs keep input and output off its own `execute` span for every call or decide per call based on the input. `III_DISABLE_TRACE_PAYLOADS` still takes precedence for the whole process.

The Node SDK records every handler's input and output on its `execute` span unless `III_DISABLE_TRACE_PAYLOADS` is set for the whole process (`iii.ts:689-726`; Rust `dispatch.rs:157-171`), and redacts by key name only (`helpers/.../payload.ts:23-44`; the engine the same, #2564). `observable: false` is documented for "one whose payloads carry credentials" (`iii-types.ts:339-343`) yet does not stop capture. A `Schema.Redacted` field crosses a call as its plaintext like any other string, so the key rule decides whether it reaches the trace store (`iii-effect/tests/across-call-redacted.test.ts`). Upstream's own `secrets` worker turns payloads off for its whole process (`secrets/src/main.rs:35`), as `connect` here does; the harness, a Rust worker, records the user's message on `harness::send`'s span, kept 30 days. `llm-router`, `session-manager` and `database` keep payloads on (only `database`'s connection functions are `observable: false`), so a worker that embeds a person's text (`router::embed`), stores it as conversation entries, or writes and reads it through `database::execute` and `query` puts it in their spans however careful it is itself; `chat-history` keeps its index in a SQLite file of its own and leaves search by meaning off by default for that reason. The per-function switch covers a function that knows its payloads are private. Redacting fields a schema marks `writeOnly` or `format: "password"` is still open. Related: #2563, #2564, #2627.

### Redact query strings in the fetch spans

Status: **pr** to iii-hq/iii (`sdk/packages/node/helpers/src/observability/telemetry-system/fetch-instrumentation.ts`).

`@iii-dev/helpers` wraps `globalThis.fetch` and records `url.full` and `url.query` as sent (`fetch-instrumentation.ts:85,94`). The URL redactor from #2627 (`payload.ts:152`) exists and is not applied there, nor does the engine apply its URL rule to those attributes (`redaction.rs:361-373`). Applying it matches OpenTelemetry's semantic conventions for `url.full`. A value that is not a credential (an email address in a query) still needs a per-worker switch: `layer()` here passes `fetchInstrumentationEnabled: false` in every worker, so no worker of this repository has the wrap. The wrap also adds `traceparent` and the caller's `baggage` to every request, whatever the host.

### Default the OpenTelemetry service name to the worker name

Status: **pr** to iii-hq/iii (`sdk/packages/node/iii/src/iii.ts`).

Without `otel.serviceName` or `OTEL_SERVICE_NAME`, every Node worker reports as `iii-node` (`helpers/.../types.ts:85`), so the console cannot tell workers apart; `iii.ts` resolves the worker name (`:506`) before calling `initOtel` (`:545`) and does not pass it. `iii-effect` sets it itself. Related: #1596, #1619.

### Keep setup messages off stdout

Status: **pr** to iii-hq/iii (`sdk/packages/node/helpers`).

With OpenTelemetry on, the helpers report setup with `console.debug` and `console.log` (`telemetry-system/index.ts:164`, `connection.ts:52,56,90,95,150,277`), so a command-line tool on the SDK cannot print clean output, and the line names the engine's address. `scripts/call.ts` here routes them to stderr. #2438 silenced only the logging after shutdown.

### Fix the `Logger` example in `@iii-dev/helpers`

Status: **pr** to iii-hq/iii (`helpers/src/observability/logger.ts:32`, `iii-example/src/hooks.ts:2`, `middleware-example.ts:1`).

The JSDoc and two example files import `Logger` from `iii-sdk`, which stopped exporting it in #1772; the observability page has it right (`@iii-dev/helpers/observability`).

### Read the SDK's version without `../package.json`

Status: **pr** to iii-hq/iii (`sdk/packages/node/iii/src/iii.ts`, its build config).

`iii-sdk` does `createRequire(import.meta.url)("../package.json")` at load (`iii.ts:1,163-164`). Bundled into one file it fails unless a `package.json` sits one folder above the entry, and where one does (a registry bundle) the worker's version is reported as the SDK's. Inlining the version at build time fixes both. The same bug was reported as #1261 and a fix offered as #1285, closed unmerged; the pull request should say why it is worth landing now.

### Metrics: a producer, the interval from the environment, one collect at shutdown

Status: **pr** to iii-hq/iii (`sdk/packages/node/helpers/src/observability/telemetry-system/index.ts`, `types.ts`).

Three small things in one place. The helpers build their `PeriodicExportingMetricReader` with only an exporter and an interval and do not expose it (`index.ts:172-174`), and Effect's `OtelMetrics.layer` throws on a reader that is already bound, so Effect histograms reach the engine as counters; a `metricProducers` option in `OtelConfig` would carry them whole. The metrics interval is not read from `OTEL_METRIC_EXPORT_INTERVAL`, though spans and logs read theirs. `shutdownOtel` calls `forceFlush()` and then `shutdown()`, which collects again (`:253-255`), so the last value of every metric is stored twice. Shrinks `iii-effect-adapters/metrics`, the mirror of Effect's registry, to `OtelMetrics.makeProducer()`.

### Telemetry per connection, not per process

Status: **pr** to iii-hq/iii (Node SDK and helpers): smallest piece first, a `trace: false` registration option.

Every client constructor calls `initOtel` (`iii.ts:545`), which overwrites the module's tracer, providers and connection (`helpers/.../index.ts:77-92`): the last one wins and the earlier providers leak. A worker that observes `observability::on-log` must not trace that observer (one span per log record; #2365 moved each activation into its own trace, which stops the loop but still writes the spans), yet wants traces for its ordinary functions, so `events` runs its observer on a second connection in a worker thread. A per-client `otel` setting, or `trace: false` on a registration, would remove the thread.

### Derive a Node function's schemas

Status: **issue** to iii-hq/iii (Node SDK).

The Rust, Go and Python SDKs derive a function's request and response schemas from its types; Node's `registerFunction` takes them written by hand, so Node workers on the registry often show "unknown". iii's release CI checks typed schemas on JavaScript bundles too (`workers/.github/workflows/build.yml:340-358`), so it catches what iii publishes; others' bundles go unchecked. `pnpm check:worker` does it here.

### An Effect entry point for the Node SDK

Status: **issue** to iii-hq/iii, as a question to the maintainers, best asked in a conversation first.

iii ships four SDKs at one version and no framework layer for any of them. The core of `packages/iii-effect` (a function as a contract with schemas, a handler as an Effect, `serve`, `call`, typed failures on the wire, a Layer for the connection; about 2,200 lines today, 1,600 to 1,800 once it is cut from our evlog wiring, guard and views, and once the entries above land) would give Node what the other SDKs have: typed registration. It could live beside the SDK as `sdk/packages/node/effect`, with `effect` as a peer dependency. Sessions, settings, views, the adapters, the workflow engine and the guard stay ours on top. The question to ask first: whether they want it, where it would live, and who would review Effect code. Nothing is filed as a pull request before that.

### Cancel a call its caller gave up on

Status: **pr** to iii-hq/iii (engine and Node SDK), the other SDKs after it.

A caller that stops waiting (interrupted, its own timeout, its scope closed) cannot tell the callee: the Node SDK has no message for it, so the callee runs to its end, its finalizers see success, its side effects all happen, and its wide event says `success` (`iii-effect/tests/across-call-interrupt.test.ts`; on 0.27.1 with `iii-effect/live/across-call.ts`). A `cancelinvocation` message from caller to engine to the host, handed to the handler as an `AbortSignal` (already a field of the handler's context type in other SDKs), would let a wrapper such as `iii-effect` interrupt the handler's fiber. Unknown or finished invocations ignore it, so it is safe to send late.

### Say how a stream ended on the writer's side

Status: **pr** to iii-hq/iii (`sdk/packages/node/iii`, channels).

A channel is pumped after the invocation's result is sent (iii-sdk 0.27.1), so the writer's invocation and wide event close before the reader reads anything, and nothing reports whether the stream then finished, lost its reader or aborted: every writer's event said `success` in 0 to 7 ms in all three cases (`iii-effect-adapters/live/map-stream-backpressure.ts`). A promise or callback on a returned stream, settled with how its channel closed, would let a wrapper record the stream's end on a second event.

## To iii: SDKs for apps

### Keep an incoming trace across a Node handler

Status: **filed** [iii-hq/iii#2835](https://github.com/iii-hq/iii/pull/2835), merged as `eed83c7fd`. Follow-up [iii-hq/iii#2936](https://github.com/iii-hq/iii/pull/2936), open.

With SDK tracing disabled, the Node SDK could lose the caller's trace ID or change its sampling decision. The change carries a valid version `00` W3C `traceparent` through asynchronous handlers and outgoing SDK calls without recording a span. The follow-up also continues a parent of a later version, as version `00` with only the sampled flag, and adds shared test vectors for the Node, Python, Rust and Go SDKs.

### Reject duplicate function IDs in an interface file

Status: **filed** [iii-hq/iii#2836](https://github.com/iii-hq/iii/pull/2836), closed in favor of iii-hq/iii#2850.

[iii-hq/iii#2850](https://github.com/iii-hq/iii/pull/2850) merged into `feat/effects` as `9959699f6`. In that revision, a repeated function ID invalidates the entire `interface.json` file, even when the entries are identical. The Node, Go, Python and Rust SDKs warn once and ignore the file's effects and schemas. Compose also rejects the invalid file.

### Run the Node SDK in an Electron app

Status: **filed** [iii-hq/iii#2830](https://github.com/iii-hq/iii/pull/2830), merged as `ab19eba63`.

The example runs `iii-sdk` in Electron's main process. A sandboxed preload exposes five typed methods to the renderer. The main process checks the calling frame, reads the native theme, observes results and streams a grayscale ramp in bounded chunks.

### Generate typed worker clients from a function catalog

Status: **filed** [iii-hq/iii#2833](https://github.com/iii-hq/iii/pull/2833), open.

The proposed generator reads a saved `engine::functions::info` batch and produces TypeScript clients for Node and browsers, plus Swift and Kotlin clients for the bindings proposed in [#2821](https://github.com/iii-hq/iii/pull/2821). Its `--check` mode reports missing or stale files without rewriting them.

### Swift and Kotlin bindings for the Rust SDK

Status: **filed** [iii-hq/iii#2821](https://github.com/iii-hq/iii/pull/2821), open.

The proposed SDKs use UniFFI to expose the Rust SDK to Swift and Kotlin applications, so both can share its implementation of the engine protocol.

### Carry the trace on Swift and Kotlin calls

Status: **filed** [iii-hq/iii#2901](https://github.com/iii-hq/iii/pull/2901), open. Builds on [#2821](https://github.com/iii-hq/iii/pull/2821).

A call made within an invocation joins that invocation's trace. An app can pass the W3C `traceparent` of its own span on each call. Without this, a call from a Swift or Kotlin handler leaves its caller's trace, since the Rust SDK looks for the trace on the thread that polls the call.

### Bound React Native streams and show how Expo handles app state

Status: **filed** [iii-hq/iii#2827](https://github.com/iii-hq/iii/pull/2827), open.

On React Native sockets without a finite `bufferedAmount`, the proposed `iii-browser-sdk` change limits each writer to 1 MiB or 1,024 frames over its lifetime. Each reader has the same limits on unread data. The Expo example shows how to close a connection when the app enters the background and reconnect when it returns.

### Notice a browser connection that died without closing

Status: **filed** [iii-hq/iii#2946](https://github.com/iii-hq/iii/pull/2946), open.

After sleep or a change of network a browser can keep a dead socket open for minutes, and until it closes the SDK says `connected` while calls run into their timeouts. The change asks the engine with the `ping` it already answers, when the page or the network comes back, after a call that nothing followed and after 30 quiet seconds, and replaces a connection that stays silent.

## To iii: the engine

### Bind worker names to authenticated RBAC sessions

Status: **filed** [iii-hq/iii#2822](https://github.com/iii-hq/iii/pull/2822), open. Addresses [#2763](https://github.com/iii-hq/iii/issues/2763).

The proposed `worker_names` field lists the exact names an RBAC session may register. The engine checks the name it will store before granting a lease or waiting for one. An empty list permits no name. Omitting the field or returning `null` preserves current behaviour.

### Keep observers waiting when a reattaching connection closes

Status: **filed** [iii-hq/iii#2940](https://github.com/iii-hq/iii/pull/2940), open. Builds on [#2822](https://github.com/iii-hq/iii/pull/2822).

When a worker's new connection closes while its `Reattach` is still running, the engine marks the observers connected to a connection that is gone, and they stay for good. With the change they stay suspended for the next `Reattach`, or are disposed when the grace period ends. A late answer of the registration hook no longer touches an observer that another connection has taken over.

### Give `AuthResult` a default in the Rust helpers

Status: **filed** [iii-hq/iii#2943](https://github.com/iii-hq/iii/pull/2943), open.

A Rust auth function builds `AuthResult` with a struct literal, which stops compiling with every field the struct gains. With `Default` it names what it sets and ends in `..Default::default()`. The default is what an auth function that returns `{}` says: the worker is admitted and may register functions.

### Say who a calling connection belongs to

Status: **filed** [iii-hq/iii#2906](https://github.com/iii-hq/iii/pull/2906), open.

An auth function can return `caller_context`, an object of ids such as a chat's. The engine stamps it on every call the connection makes, as `caller.context`, and a client cannot set it. A function that keeps something per chat can then rely on it instead of an id in the payload, which is only a claim.

### Tell an auth function the id its connection gets

Status: **filed** [iii-hq/iii#2948](https://github.com/iii-hq/iii/pull/2948), open.

An auth function knows who holds the token, and a called function knows `caller.worker_id`, but nothing connects the two. With `connection_id` in the auth function's input it can keep a note of its own and say later whose connection it was. `engine::workers::is-connected` answers whether a connection id is open, also for connections that `engine::workers::list` leaves out.

### Say which namespace a caller is in

Status: **filed** [iii-hq/iii#2934](https://github.com/iii-hq/iii/pull/2934), open. Builds on [#2906](https://github.com/iii-hq/iii/pull/2906).

`caller.namespace` names the namespace the calling worker registered in, for functions and for observers' filters. A worker name is unique only within its namespace, so the name alone does not identify a caller.

### Give an engine an id of its own

Status: **filed** [iii-hq/iii#2954](https://github.com/iii-hq/iii/pull/2954), open. [#2955](https://github.com/iii-hq/iii/pull/2955), open, builds on it and closes [#2944](https://github.com/iii-hq/iii/issues/2944).

An engine is known only by its address, so the same one at a second address looks like a new one. With the change it makes a key pair on its first start and keeps it with its data. `engine::health::check` answers the public key and its SHA-256 as the id, which stays the same after a restart or a move. A copy of the data folder has the same id. Anybody can repeat an id, so `engine::identity::prove` in the second pull request signs a random value with the engine's key. That shows the engine can be reached at an address, not that nothing sits in between.

### Say when `engine::functions::list` has not changed

Status: **filed** [iii-hq/iii#2905](https://github.com/iii-hq/iii/pull/2905), open.

Every answer carries a `version`. A caller that sends it back as `known_version` gets a short "unchanged" answer while the rows are the same, and `fields` picks what each row carries. A page that keeps the list no longer fetches all of it after every reconnect.

### Give each console page its own realm and connection

Status: **filed** [iii-hq/iii#2926](https://github.com/iii-hq/iii/pull/2926), open. Addresses the engine's part of [#2783](https://github.com/iii-hq/iii/issues/2783), also open.

Every worker page in a console tab shares one engine connection under the browser SDK's default `browser:<random>` name, so a function cannot tell which page called it. The pull request reserves worker names that start with `page:`: a session registers one only if its auth function grants the exact name, or a prefix in the new `worker_name_prefixes`. It builds on [#2822](https://github.com/iii-hq/iii/pull/2822) and includes its commits until that merges.

The console's part of the issue has no pull request yet: a realm and a connection per page, a confirm the console renders itself, and loading a page only for allowed worker versions.

### Let a configuration entry name the workers that may write it

Status: **filed** [iii-hq/iii#2897](https://github.com/iii-hq/iii/pull/2897), open. Addresses [#2784](https://github.com/iii-hq/iii/issues/2784), also open.

The proposed `writers` list on a configuration entry names the workers that may change it. For an entry with a list, `configuration::register`, `ensure`, `set` and `migrate` refuse other workers. An empty list allows no worker writes, and a new entry without the field stays open. The pull request builds on [#2822](https://github.com/iii-hq/iii/pull/2822), which [binds worker names to authenticated sessions](#bind-worker-names-to-authenticated-rbac-sessions), and includes its commits until that merges.

### Save a configuration value only while it is still the one read

Status: **filed** [iii-hq/iii#2947](https://github.com/iii-hq/iii/pull/2947), open.

`configuration::set` replaces the whole value, so two callers that read the same value and change different settings undo one of the changes. With `expected`, the value the caller read, the call fails with `VALUE_CHANGED` when something else is stored by now. Without the field nothing changes.

### Show which usage events the engine sent

Status: **filed** [iii-hq/iii#2949](https://github.com/iii-hq/iii/pull/2949), open.

`iii-telemetry::sent` returns the last 20 anonymous usage events the engine sent, taken from the payload after it was sent. Only email addresses are replaced. What is sent, and how it is turned off, stays the same. Events from the console in the browser and from other `iii` commands are not included.

### Find a log record by what it holds

Status: **filed** [iii-hq/iii#2697](https://github.com/iii-hq/iii/issues/2697), open.

The [original request](#logs-filter-by-attribute-keep-more-than-1000) covers filters, eviction reporting, a cursor and disk retention. Filters, eviction reporting and the cursor have merged. Disk retention is filed as [#2962](https://github.com/iii-hq/iii/pull/2962), below.

### Filter `engine::logs::list` by attribute and service name

Status: **filed** [iii-hq/iii#2736](https://github.com/iii-hq/iii/pull/2736), merged.

Part of #2697. `engine::logs::list` takes `attributes` (`[key, value]` pairs, all must match), `exclude_attributes` and `service_name`, as `engine::traces::list` does. A key that names no attribute exactly is a filter path without a root, so `log\.data.order_id` finds what an SDK `Logger` logged. Lets a worker find a wide event by its business key without a store of its own.

### Allow `null` in the `observability::on-log` schema

Status: **filed** [iii-hq/iii#2737](https://github.com/iii-hq/iii/pull/2737), merged as `275108f2a`.

Part of #2697. The schema declared `trace_id`, `span_id` and the instrumentation scope's name and version as required strings; the engine sends `null` for them on records without a trace or scope.

### Say what `engine::logs::list` no longer holds

Status: **filed** [iii-hq/iii#2762](https://github.com/iii-hq/iii/pull/2762), merged as `712db80fb`.

Part of #2697. The response counts the records the store evicted or cleared (`evicted`) and gives the newest timestamp among them (`newest_evicted_unix_nano`): an answer whose `start_time` is after it lost nothing the store received, whatever order records arrived in. The oldest record still held would not show that, since capacity evicts by arrival order.

### A cursor on `engine::logs::list`

Status: **filed** [iii-hq/iii#2825](https://github.com/iii-hq/iii/pull/2825), merged as `be0095184`.

Part of #2697. A reader can pass `after` to resume in arrival order from the last `sequence` it processed. The response includes `store_id` to detect a new store and `newest_evicted_sequence` to tell whether unread records might have been lost.

### Keep logs on disk beside their traces

Status: **filed** [iii-hq/iii#2962](https://github.com/iii-hq/iii/pull/2962), open.

The last part of #2697, which it closes. `log_storage` in the configuration of `iii-observability` keeps log records on disk with an age and a size limit of their own, as `trace_storage` does for traces. `engine::logs::list` then answers past the limits of memory and past a restart, `after` goes on where a reader was, and `evicted` counts only what is gone from disk too. New installations have it on. A configuration without the block keeps logs in memory only.

### Answer a time window in `engine::traces::list` without reading every trace

Status: **filed** [iii-hq/iii#2909](https://github.com/iii-hq/iii/pull/2909), open.

A call with `start_time` or `end_time` read the headers and attributes of every stored trace. The change picks the candidates from the first start and last end the store already keeps per trace. On a store of 13,388 traces, the list of the last 10 seconds went from 730 ms of processor time to under 10 ms.

### An allocator of its own for the musl build

Status: **filed** [iii-hq/iii#2927](https://github.com/iii-hq/iii/pull/2927), merged as `1301dd75f`.

musl's allocator takes one lock for every allocation, so an engine that builds large answers for several workers at once mostly waits for it. With mimalloc, opening console pages took about 1 s of processor time instead of 4 s, close to the glibc build. The documentation for choosing a build was [an entry of its own](#say-which-linux-build-to-use-on-a-server).

### Keep SDK metrics beyond the engine's memory

Status: **pr** to iii-hq/iii (`engine/src/workers/observability/otel.rs`): forward ingested metrics to the configured OTLP exporter, as logs already are.

`ingest_otlp_metrics` writes the metrics workers send only to the in-memory store, even with `metrics_exporter: otlp` (`otel.rs:4963-5101`), which holds 10,000 entries for an hour and loses them on restart; logs, by contrast, are forwarded with `logs_exporter: otlp`. Each export stores one entry per metric name, so the SDK's nine `iii.worker.*` gauges cost 540 entries an hour per worker. Forwarding ingested metrics to the configured exporter would make them usable. Related: #1859, #2296, #2284.

### Relay a stream writer's abort reason

Status: **pr** to iii-hq/iii (`engine/src/workers/worker/ws_handler.rs`, and the docs pages that state the limit).

Between two workers the reader of an aborted channel gets `channel writer aborted: closed with code 1011`: the engine builds the reason from the close code and drops the reason the Node SDK sends (`ws_handler.rs:215-217`; `channels.ts:178` sends it). The limit is documented on the streaming page, the 0.26 upgrade page and the Node SDK reference. Relaying it, within the WebSocket close reason's 123 bytes, lets a typed failure of an Effect `Stream` travel as the abort itself instead of an in-band last line. Related: #2398.

### An idle timeout for an attached channel

Status: **pr** to iii-hq/iii (`engine/src/workers/worker/ws_handler.rs`, `engine::channels::create`).

Neither end of an attached channel has a timer (0.27.1): a reader that never reads holds its writer, and up to 64 frames in the engine, for as long as both stay connected; the 5-minute sweep covers only an end that never attached. Read in source, not measured. An optional `idle_timeout_ms` on `engine::channels::create` that aborts the channel when no frame moves for that long.

### Tie a configuration change to its notice

Status: **pr** to iii-hq/iii (`engine/src/workers/configuration/configuration.rs`).

A `configuration::set` call and the `configuration::on-updated` notice it causes are separate traces, and the notice names no caller, so a worker's reload cannot point back at the change. `fan_out` emits with the default emission (`configuration.rs:189-196`; a new trace each), while `stream::on-changed` already carries the caller's trace (`workers/stream/stream.rs:796-806`, `emit_with` with an injected `traceparent`). Doing the same for configuration puts the reload in the change's trace. `iii-effect` records the notice's invocation id and time on the reload event meanwhile. Related: #2434.

### Say when `configuration::ensure` keeps a value the new schema refuses

Status: **pr** to iii-hq/iii (`engine/src/workers/configuration/store.rs`, `structs.rs`).

`ensure` keeps a stored value without validating it (`store.rs:396-407`), on purpose, and then `configuration::get` refuses that same value with `SCHEMA_INVALID`, so a worker whose new version narrows a field cannot read its entry until someone sets it. An optional `validation_error` on the `ensure` response (not a new `action`, so clients that match on it keep working) lets the worker say so at start. `iii-effect` keeps running on the defaults and logs the refusal.

### Let a worker remove its configuration entry

Status: **issue** to iii-hq/iii (`engine/src/workers/configuration`).

No function deletes an entry, and the 0.25 upgrade page says so on purpose ("The worker registers no function that deletes an entry"), although the store can (`store.rs:674`) and `on-updated` reports `deleted` when `migrate` renames one. A test entry, or the entry of a worker that is gone, stays in the console until its file is deleted on the engine's host. A design question: a delete restricted to the entry's owner and the console.

### Keep a worker's configuration schema across an engine restart

Status: **pr** to iii-hq/iii, once reproduced: the engine keeps a registered schema with its entry.

After the engine restarted under it, a running `mcp-client` reconnected and re-registered its functions, but `configuration::set` on its entry then failed with `SCHEMA_UNAVAILABLE` until the worker restarted. The source explains it for every worker that ensures its entry once at start (49 of iii's own, and probably `iii-effect`'s `settings.ts`): the schema is held in memory only (`configuration/structs.rs:25`; the README says it is absent "until a worker re-registers after boot"), and the SDK replays functions and observers but not `ensure`. Either the engine keeps schemas, or the SDKs replay `ensure`. Reproduce first: restart the engine, then call `configuration::set`. Related: #1901.

### Say who can read a configuration entry

Status: **issue** to iii-hq/iii (configuration). _Security._

`configuration::get` returns any entry to any worker and expands `${VAR:default}` against the engine's environment on read (`configuration.rs:476-501`); #2434 kept values out of observer payloads, not out of other workers' reads. An entry must therefore hold secret references, never values, and nothing says so. A per-entry read restriction, or a plain statement in the configuration docs that entries are readable by every worker.

### A reload hook without a public function

Status: **pr** to iii-hq/iii (`engine/src/observer/owner.rs`, the engine protocol docs).

To hear about its own entry a worker registers `<worker>::on-config-change` as the observer's target, and anyone can call it, so every worker denies it to agents in `iii-permissions.yaml`. A private function cannot be the target, even when the observing connection hosts it (`owner.rs:1131-1146`), and the protocol page says both that it can (`engine-protocol.mdx:478`) and that it cannot (`:891`). Letting a connection's own private function be its observer's target removes the public function and fixes the page.

### Copies of one worker

Status: **issue** to iii-hq/iii.

The engine allows one live process per worker name and namespace and one exporter per function id. Since 0.28.0-rc.2, `worker_name_conflict: wait` (#2640) lets a replacement wait and take the name, which fixes rolling restarts; two copies serving at once are still refused (`protocol.rs:42-45`). Several live instances of one worker sharing its function ids, the engine choosing one per call, would make copies plain. #2375 proposed shared ownership and was closed unmerged without a reason; ask what they would accept.

### A delivery timeout per subscription

Status: **pr** to iii-hq/iii (`engine/src/observer/dispatch.rs`), then iii-hq/workers (`queue`): the engine honours a per-observer timeout first.

A handler that took 35 s got a second delivery at 30 s while the first still ran (0.27.1): topic deliveries are bounded by the engine-wide `observers.activation_timeout_ms` (`dispatch.rs:2538-2567`), and the queue's own 30-minute per-call timeout loses to it (`queue/src/on_message.rs:226-235`). The engine has to honour a per-observer timeout before `queue` can offer one. Related: #1927, #1929.

### A gate before every call

Status: **issue** to iii-hq/iii. _Security_: the proposal goes out; the table of what today's doors miss does not. The write-up is [below](#a-gate-before-every-call-1).

### Say who owns a function

Status: **issue** to iii-hq/iii. _Security._

The engine gives a function id to whichever connection registers it first (`engine/mod.rs:3783`), and a call cannot name the worker it expects (`protocol.rs:247-300`), so a program that registers `rules::decide` while the rules worker is stopped answers in its place. An owner the caller can pin (a worker name on a call, or an id reserved to one worker) closes that. `rbac.on_function_registration_function_id` can refuse a registration, but only for sessions on the main listener. Related: #1520, #1844, #2041.

### Propagate the agent's mark through a call chain

Status: **issue** to iii-hq/iii. _Security._

iii's agentic spec (`tech-specs/2026-06-08-agentic/README.md:500-505`) says the engine MUST carry agent provenance through nested calls, so that a function an agent calls cannot launder a call by making it itself. A call's caller has one level of parent, asserted by the SDK (`protocol.rs:840-870`); the harness's `__harness_session` metadata stops at the first hop. Ask where it stands. Related: #2040, #2039.

## To iii: the CLI and Compose

### Update the engine within its minor line

Status: **pr** to iii-hq/iii (`engine/src/cli`): a version argument on `iii update`.

`iii update` goes only to the latest release and takes no version (`main.rs:250-262`, `update.rs:95-200`), so an engine that must stay on the minor its workers' SDK shares (the one-version-line rule) cannot be kept patched by iii itself. Workers already stay inside their range through `compose::update`. A `--within minor` (or a version argument) would let a host keep the engine current without a script of its own.

### `compose::update`: a dry run

Status: **filed** [iii-hq/iii#2826](https://github.com/iii-hq/iii/pull/2826), merged as `861ccc4f1`.

At [`3e1e4e9`](https://github.com/iii-hq/iii/blob/3e1e4e9b839ad076488dbe52233e36aaa3b08986/crates/iii-compose/src/remote.rs#L2198), `compose::engine-check` previews an engine update. There was no equivalent for workers. A host that wanted to preview a worker update had to repeat Compose's selection and version resolution. For example, a bare update selects `latest` for ordinary package roots, while a named worker without a version keeps its declared selector. The sandbox adapter follows its own version range.

`compose::update-check` takes the same `file`, `worker` and `workers` as `compose::update` and shares its resolver. It reports the locked and proposed versions, the resulting selector and why a worker would stay put, without downloading packages, writing files or restarting workers.

### One restart policy for every worker in a Compose file

Status: **filed** [iii-hq/iii#2907](https://github.com/iii-hq/iii/pull/2907), merged as `36341ddfd`.

`restart_default` in `worker-compose.yaml` is the restart policy of every worker that declares none. Without either, a worker stays down after a crash.

### List what a Compose daemon is doing

Status: **filed** [iii-hq/iii#2933](https://github.com/iii-hq/iii/pull/2933), open.

`compose::operations` answers at once with every accepted operation that has not ended and every project a change holds. A script that stops or replaces the daemon can then ask whether a change is under way.

### `fx::check`: name an HTTP method that has no effect type

Status: **filed** [iii-hq/iii#2908](https://github.com/iii-hq/iii/pull/2908), closed without a merge: iii plans effect types for `PUT`, `PATCH` and `DELETE` instead, after the release of iii fx.

Only `GET` and `POST` have HTTP effect types. For any other method in a mock, `fx::check` asks for a type that does not exist. The change made it say so and grade the function `unknown`.

### A Compose test that read a log too early

Status: **filed** [iii-hq/iii#2896](https://github.com/iii-hq/iii/pull/2896), merged as `0d34ec772`.

A test of a double Ctrl-C during an update read the guard's log before its last line was written, so it failed at random on slow runners. It now waits for that line.

### Publish dates, and a minimum age on `compose::update`

Status: **issue** to iii-hq/iii (Compose, registry): the registry's resolve answer is served by code that is not in the public repository.

A host that wants releases to settle for a few days before taking them has no date to go by: the registry's resolve answer carries none, so a script reads the CDN's `Last-Modified`. Publish dates in the resolve answer and an optional minimum age on `compose::update` would make a cooldown one setting.

### Let `compose::stop` wait for work in flight

Status: **pr** to iii-hq/iii (`crates/iii-compose`): a bounded drain option on stop.

Compose cannot list the operations in flight and `compose::stop` does not wait for them, so stopping a worker for an update can cut a call or a delivery in half; a host has to read traces to guess when it is quiet. A drain option on stop (stop taking new work, wait up to a bound for what is running) would make updates safe by default.

### Print the call's trace id from `iii call`

Status: **pr** to iii-hq/iii (`engine/src/cli/cli_call`).

`iii call` prints the result but not the trace id of the call it made, so finding that call's logs and spans takes a time-window search. `scripts/call.ts` here exists only to print it; printing it (on stderr, or with a flag) would let it go.

## To iii-hq/workers, by worker

### Compare a worker's permission rules with its captured function IDs

Status: **pr** to iii-hq/workers (opt-in report).

A renamed function can leave a stale rule in `iii-permissions.yaml`. The interface collector checks schemas, and the approval gate tests specific policies. A worker could opt into a report that uses the gate's parser to flag exact IDs in its own namespace missing from its captured interface. Allow explicit exceptions for dynamic registrations. Global policies, cross-worker rules and patterns need separate treatment.

### A released worker reports the previous release's version

Status: **filed** [iii-hq/workers#2447](https://github.com/iii-hq/workers/pull/2447), open. Addresses [#2348](https://github.com/iii-hq/workers/issues/2348).

A worker built before its manifest version changes can report the previous version in `engine::workers::list`. The proposed Prepare Release workflow updates the manifest and affected lockfiles first, then identifies the exact commit to build.

### `state`: a durable write on the public functions

Status: **pr** to iii-hq/workers (`state`): smallest piece first, `durable` on the public writes using the flush the private compare-and-set already has; per-key files after.

Public state writes wait for the periodic save. A write acknowledged just before a `kill -9` was lost (0.27.1). The private compare-and-set offers `durable: true`. File-backed state 0.23.5 wrote every dirty scope, but [0.24.2](https://github.com/iii-hq/workers/blob/state/v0.24.2/state/README.md#install) documents and syncs the named scope only. `iii-effect-workflow` makes each journal write durable in its own scope. A public durable write would allow the same guarantee without permanent namespace claims.

### `state`: expiry on a key

Status: **pr** to iii-hq/workers (`state`).

`state::set` accepts and ignores a `ttl` field (`structs.rs:8-17`; no expiry code anywhere in `state/src`). Rate-limiter records, released locks, expired cache entries and finished workflow rows stay forever. A `ttl_ms` on `set` and compare-and-set, with a `deleted` event when it fires, would bound that and make a lease one call. #638 asked the same in the Motia days and was closed.

### `state`: delete keys by prefix

Status: **pr** to iii-hq/workers (`state`).

`state` has no delete by prefix, so Effect's `KeyValueStore.clearPrefix` costs one non-atomic call per key. An atomic `delete_prefix` closes it. The other half of this entry is done upstream: since [#2426](https://github.com/iii-hq/workers/pull/2426), `state::entries` returns keys with their values by `prefix`, in pages with a cursor.

### `state`: a version per key

Status: **pr** to iii-hq/workers (`state`); after the other `state` changes.

`state::on-changed` is unordered and not replayed (three events of one key arrived as deleted, updated, created; 0.27.1), and compare-and-set compares whole values. A version that each write increments, returned by `get` and `set` and carried on the event, would let an observer drop stale events and a writer compare a number. Related: #2011.

### `state`: private scopes a worker can clean up

Status: **pr** to iii-hq/workers (`state`).

`state::claim-namespace` gives the owner only `get`, `list` and compare-and-set (`functions.rs:202-209`): no `delete`, `list_keys` or `update`, and a claim cannot be released. The owner can null a key through its compare-and-set but not remove it, so sessions do not claim their scopes and stay readable by anyone allowed `state::get`.

### `state`: a delete that only removes what its writer last saw

Status: **pr** to iii-hq/workers (`state`); low.

`state::delete` reads and deletes in two store calls (`functions.rs:560-590`), so a write between them is erased unreturned. Compare-and-set to `null` already works as a conditional delete (a stored null counts as absent, `store.rs:595-598`), but leaves the key in `list` and emits `updated`. An `expected` on `state::delete` would make it a real delete. Our side does not wait for it: see [Sessions delete by compare-and-set](#sessions-delete-by-compare-and-set).

### `state`: a caller check on a claimed scope's accessors

Status: **pr** to iii-hq/workers (`state`). _Security._

`state::claim-namespace` takes a worker's scopes out of the public `state::*` functions and checks that the claimant is the worker it names, but the accessors it registers (`<worker>::state::get`, `list`, `compare-and-set`) check only the scope (`functions.rs` at `50b5ade`), so the scope is private from the public functions and not from other callers. `tailscale` keeps the policy it may roll back to there and validates whatever it restores; `agent-guard` denies agents `*::state::*`. The same caller check `claim-namespace` does, on each accessor, would make the scope private.

### `state`: reserved scopes before their owner claims them

Status: **issue** to iii-hq/workers (`state`). _Security._

The state README calls the `harness_binding` scopes reserved; the worker reserves only its own claim and barrier scopes (`functions.rs:85-87,190-191`), and `harness_binding` becomes reserved only once the harness claims it. Say so in the README, or reserve the stock workers' scopes from the start.

### `state`: compare-and-set on Redis watches the whole scope

Status: **pr** to iii-hq/workers (`state`).

On the Redis adapter `compare-and-set` watches the scope, not the key, and gives up after 8 tries (`REDIS_CAS_MAX_ATTEMPTS` in `state/src/adapters.rs`), so writers to different keys of one scope fail each other. A journal that keeps every pending row in one scope, as `iii-effect-workflow` does, would turn contention into failed writes; the stock `workflow` worker avoids compare-and-set for this reason. Read in source; the file adapter, the default, does not have it. Watching a version key per field, as the adapter's own comment suggests.

### `queue`: do not lose a topic's messages when a subscriber restarts

Status: **pr** to iii-hq/workers (`queue`), in two pieces: the iii docs page corrected to what the code does, then delivery of held copies to a re-created subscription.

A subscription keeps taking a topic's messages for 30 s after its worker goes and keeps what it took for a later observer with the same id or group; messages published after that window, or to a topic with no subscription, are never delivered and stay in the store (`subscribers.rs:707-754`, `builtin.rs:293-304,375-420`). The SDK's default observer id is new in each process (`iii.ts:1017`), so every restart is a new subscription. iii's durable-execution tutorial says a restarted worker with the same id "picks up what arrived while it was down". Delivering held copies to a re-created subscription, and dead-lettering what none will take, would make that true.

### `queue`: a delay on delivery

Status: **pr** to iii-hq/workers (`queue`).

`queue_config.delay_seconds` and `visibility_timeout` are parsed and never read (`subscriber_config.rs:45-52`); `queue::define` and `engine::queue::enqueue` refuse a delay; `iii::durable::publish` ignores one. The builtin store already keeps a `ready_at_ms` per job for retries (`store.rs:57`). Durable timers, retries with a pause and delayed offers need one; without it `iii-effect-workflow` sweeps every 10 s.

### `queue`: deduplicate on enqueue, and return an id

Status: **pr** to iii-hq/workers (`queue`).

Two enqueues with the same `messageReceiptId` were both delivered (0.27.1): the receipt id becomes the message id and is never compared (`runtime.rs:347-379`), and `iii::durable::publish` returns `null` (`functions.rs:245-257`). A caller-supplied `dedup_key` within a window, and an id from `publish`. Related: #811.

### `queue`: say why and when a message failed

Status: **pr** to iii-hq/workers (`queue`).

Every dead-letter entry says `"function call failed"`, a constant (`functions.rs:413`), and its `failed_at` is the enqueue time (`:414`). `max_retries` counts retries for a function queue (4 deliveries for 3) and deliveries for a subscription (3 for 3). Keeping the handler's code and message, the real failure time, and one meaning for the count.

### `queue`: delete a queue

Status: **pr** to iii-hq/workers (`queue`); low.

No function deletes a topic, a queue definition or its counters, so test topics and their stranded messages stay. A `queue::delete` and a purge.

### `queue`: count a topic's subscribers

Status: **pr** to iii-hq/workers (`queue`), with the iii queues page.

`list_topics` returns `subscriber_count: 0` and `topic_stats` `consumer_count: 0` always: both are hard-coded, and a unit test asserts it (`functions.rs:319,337,724`). The queues page shows 1. Related: #1743, #1967.

### `cron`: a time zone on a schedule

Status: **withdrawn**. Done upstream: saved schedules ([iii-hq/workers#2427](https://github.com/iii-hq/workers/pull/2427), merged as `68e2cc059`) take an IANA `timezone`.

`cron::on-tick` itself still reads its expression in UTC, so a job observed that way observes a wider expression and skips the wrong ticks.

### `cron`: optional catch-up

Status: **withdrawn**. Done upstream: a saved schedule ([iii-hq/workers#2427](https://github.com/iii-hq/workers/pull/2427)) with `missed: "run_once"` runs once on return, however many fires passed while nothing could run them.

`cron::on-tick` still replays nothing. Related: #1257.

### `cron`: a one-shot that survives a restart

Status: **withdrawn**. Done upstream: a saved schedule ([iii-hq/workers#2427](https://github.com/iii-hq/workers/pull/2427)) is kept in `state`. With `max_fires: 1` and `missed: "run_once"` it runs once, also when its time passed while the engine was down.

A run that a crash interrupts is not started again, so work that must be done at least once still needs a record of its own.

### `http`: let a failed call reach a web caller as what it is

Status: **pr** to iii-hq/workers (`http`).

A function behind a route that fails reaches the HTTP client as 500 with its error code and message in the body (`handler.rs:226-241`, `middleware.rs:59-64`): a refusal cannot be told from a defect, and a defect's message (`boom in handler`, a path, a query) goes to whoever sent the request. Mapping refusal codes to 403 and 503, and answering other failures with `{ code: "INTERNAL_ERROR", error_id }` while logging the message under that id, with an opt-in per route to pass messages through.

### `http`: an outside client's trace

Status: **pr** to iii-hq/workers (`http`): an opt-in setting, since continuing the client's trace is deliberate (#1921); low.

The http worker continues a `traceparent` and `baggage` an outside client sends (`handler.rs:298-333`), on purpose (#1921), so anyone who reaches a route can add spans to a trace whose id they know. A setting to start a new trace for outside requests, with the client's as a link.

### `http`: repeated query keys and headers

Status: **pr** to iii-hq/workers (`http`).

`query_params` and `headers` are maps of one string each (`types.rs:24-25,36-39`): `?a=1&a=2` arrives as `a=2`. A buffered response can already send two `Set-Cookie` lines; a streamed response's `set_headers` cannot. `string | string[]` values, which the Node SDK's `InternalHttpRequest` already declares.

### `http`: a catch-all route

Status: **pr** to iii-hq/workers (`http`).

Routes match `:name` segments only, with equal segment counts (`routes.rs:89-110`), so an Effect `HttpRouter` with wildcard routes cannot be served through one function. A trailing `*rest` segment.

### `web`: fetch through an egress route

Status: **pr** to iii-hq/workers (`web`).

`web::fetch` always connects from its own host: `fetch.rs:185-190` builds a `reqwest` client per request with no proxy, and pins the address it resolved itself (`.resolve(hostname, address)`, the SSRF guard). A caller whose traffic to a site must leave through a given exit node cannot use it. The change: an optional `via: { route }` on the request, naming a `tailscale` egress route. `web::fetch` asks that route for its proxy and sends through it, failing when the route is not up and never connecting directly. It hands the host name to the proxy, so the name resolves at the exit; the SSRF guard keeps applying to the proxy's own address, which must be loopback.

### Bind PostgreSQL parameters according to the prepared statement

Status: **filed** [iii-hq/workers#2255](https://github.com/iii-hq/workers/pull/2255), merged as `9436d311d`.

On `database` 0.6.8, binding the string `12345678` directly to `$1::bigint` returns `3544952156018063160` because the driver sends its eight text bytes as a binary integer. The PostgreSQL adapter binds strings as text and the live test checks that an explicit cast preserves the value.

### Interrupt a SQLite statement at its timeout

Status: **pr** to iii-hq/workers (`database`).

A cross join sent with `timeout_ms: 50` ran for 612 s, and while it ran every write on the engine failed with `database is locked` (0.27.1): the SQLite driver honours `timeout_ms` only as a budget around its blocking task (`driver/sqlite.rs:16-17`), and `terminateQuery` refuses SQLite. On `database` 0.6.8 a `timeout_ms: 300` read still ran to its end in 1.9 s, and a 20-million-row insert whose caller gave up after 300 ms landed in full while the next write waited for the lock (`iii-effect-adapters/live/map-sql.ts`, on a scratch engine). `sqlite3_interrupt` (or a progress handler) at the deadline.

### Roll back a transaction whose caller is gone

Status: **pr** to iii-hq/workers (`database`), once the worker can learn that a caller disconnected; if it cannot, the engine piece comes first.

After the worker holding a transaction exited, other writes failed with `database is locked` until the transaction's deadline (up to 300 s): a transaction records no owner (`transaction.rs`). Rolling back when the beginning worker disconnects needs a disconnect signal the worker does not get today.

### Return 64-bit integers intact from SQLite and MySQL

Status: **pr** to iii-hq/workers (`database`).

`9007199254740993` stored as an INTEGER in SQLite came back as `9007199254740992` (0.27.1). Postgres `int8` already returns a string (`value.rs:76-77`, `pg_decode.rs:349`); SQLite (`sqlite.rs:142`) and MySQL (`mysql.rs:327-330`) emit numbers. The same string form beyond 2^53 for both.

### Allow savepoints inside a transaction

Status: **pr** to iii-hq/workers (`database`).

`transactionExecute` refuses `SAVEPOINT`, `RELEASE` and `ROLLBACK TO` with `BEGIN` and `COMMIT` (`tx_sql_guard.rs:47`), so Effect's nested `withTransaction` and `SqlMessageStorage` cannot run on the database worker. A savepoint cannot outlive its pinned connection the way a bare `BEGIN` can, so allowing the three is safe.

### Let the caller name a transaction

Status: **pr** to iii-hq/workers (`database`).

`database::beginTransaction` returns the transaction's id in its answer (`begin_transaction.rs:21-30`); when the answer is lost the transaction stays open, holding SQLite's write lock until its deadline, and nothing lists open transactions. An id or idempotency key from the caller.

### Keep a connection-setting `PRAGMA` from outliving its call

Status: **pr** to iii-hq/workers (`database`); low.

The pool already refuses seven dangerous pragmas (`pool/sqlite.rs:18-47`), but a `busy_timeout` set through `database::query` stayed on the pooled connection for the next eight callers (0.6.8). Refuse connection-state pragmas too (`busy_timeout`, `foreign_keys`, `synchronous`), or reset a connection when it returns.

### Send error codes as codes

Status: **pr** to iii-hq/workers (`database`, `storage`).

Both workers put their error as JSON inside a handler message (`database/src/error.rs:58-63`, `storage/src/error.rs:101`), so a caller gets `invocation_failed` with `handler error: {"code":"OBJECT_NOT_FOUND",…}` and a backtrace. The Rust SDK's `Error::Remote { code }`, which many of iii's workers use, carries the code itself. Removes the text parsing in our adapters.

### Bind PostgreSQL parameters through their text input

Status: **filed** [iii-hq/workers#2255](https://github.com/iii-hq/workers/pull/2255), merged as `9436d311d`.

`database` 0.6.8 sent a string parameter in binary format for whatever type PostgreSQL inferred, so its UTF-8 bytes were read as that type's binary form: `"12345678"` bound as `$1::int8` came back as 3544952156018063160, a base64 string bound to `bytea` was stored as its characters, and timestamp text failed with `22P03`. Every parameter now goes in text format, parsed by the server's own input routine for the type; a `bytea` string is decoded from base64 first. Until a release carries it, our database adapter sends no string where PostgreSQL expects a number, bytes or a time.

### `document::ocr` without `file://` in the browser

Status: **filed** [iii-hq/workers#2448](https://github.com/iii-hq/workers/pull/2448), merged as `95681ebdf`. Closed [#2256](https://github.com/iii-hq/workers/issues/2256).

With both workers updated, `document::ocr` sends scanned PDF bytes to `browser::render-pdf-page`. The browser can keep `allowed_schemes` limited to HTTP and HTTPS. If an older browser lacks that function, the fallback needs a file path and `file` in `allowed_schemes`. Browser defaults are unchanged.

### A database connection only its owners can use

Status: **pr** to iii-hq/workers (`database`). _Security._

A named connection of `database` can be used by any worker on the engine, so a worker that keeps a person's records has to keep them in a file of its own instead of in the stock layer. A connection setting naming the workers that may use it (`owners`), with every other caller refused as `FORBIDDEN` (as a `private: true` function already refuses other workers), would let such records live in `database`.

### Keep a database's rows out of traces

Status: **pr** to iii-hq/workers (`database`), on the SDK's switch in [Keep a function's payloads out of traces](#keep-a-functions-payloads-out-of-traces).

`database::query`, `execute` and the transaction functions keep trace payloads on: only the connection functions are `observable: false` (`main.rs:383-426`), and `III_DISABLE_TRACE_PAYLOADS` turns capture off for every database the worker serves and every caller. A worker that keeps a person's own text in a database (`chat-history`'s index of their conversations with assistants) would put every row it writes and every row a search returns into the engine's traces, so `chat-history` keeps a SQLite file of its own instead. A setting on a connection entry (`trace_payloads: false`) that the worker honours for every call on that connection, through the SDK's per-function or per-call switch.

### Tool choice on the router

Status: **filed** [iii-hq/workers#2411](https://github.com/iii-hq/workers/pull/2411), open.

The optional `tool_choice` on `router::chat`, `router::complete` and `router::count_tokens` lets a caller leave tool use to the model, forbid it, require it or name a function. The router rejects a choice other than `auto` when the provider has not declared support.

### `harness`: keep a queued message until the transcript append succeeds

Status: **filed** [iii-hq/workers#2349](https://github.com/iii-hq/workers/pull/2349), merged as `32362fdf1`.

In harness 1.23.0 to 1.23.3 the drain removed an acknowledged queued message before appending it to the transcript, so a restart in between could lose it. The message is now kept until the append succeeds.

### `harness`: let a worker ask the pre-call chain

Status: **pr** to iii-hq/workers (`harness`, with `approval-gate` for holds).

`harness::hook::on-pre-call` runs the pre-call hooks (`approval-gate`, guards) only for the harness's own agents, and is private: a worker gets `FORBIDDEN` (engine 0.27.1). So `iii-effect-adapters/tool-gate` lists the hook's observers and asks their targets itself, re-implementing the harness's globs, order, projection and failure rules (`harness/src/hooks/runner.rs`), which can drift; and it refuses a hold, because `approval::resolve` settles one only by resuming a harness turn. A public `harness::check-call { session_id, call }` that runs the same chain, and returns a pending id that `approval::resolve` can settle outside a turn, would let every loop outside the harness ask one place and wait for a person. It stays advisory until the engine carries the agent mark through each hop or gates every call itself ([A gate before every call](#a-gate-before-every-call)).

### Say what `usage.input` counts

Status: **pr** to iii-hq/workers (`llm-router`); one doc comment.

Every provider already reports `input` as the cache-miss slice, separate from `cache_read` (`provider-openai/src/sse.rs:220` says so, and eight others do the same), but `Usage` (`types/events.rs:120-133`) and the README do not.

### Request interception hangs `browser::dynamic-fetch`

Status: **withdrawn**. Done upstream: [iii-hq/workers#2331](https://github.com/iii-hq/workers/pull/2331), merged as `daa90140e`, released in browser 0.3.15.

With `block_ads`, `disable_resources`, `blocked_domains` or proxy authentication, a call ran into its timeout because the paused document request was never continued.

### TLS for `browser::sessions::attach`

Status: **pr** to iii-hq/workers (`browser`).

`attach` dials through chromiumoxide 0.9, whose `async-tungstenite` 0.32 has no TLS feature (`Cargo.lock:130-144`), so a `wss://` address fails; and the connect errors of `attach`, `tabs::list` and the compat path print the address (`session.rs:2527,2688`, `scrapling/cdp.rs:351`), which for hosted browsers carries a token. `async-tungstenite` with a rustls feature as a direct dependency, and no address in those errors. Useful for any remote Chrome.

### A remote browser behind every `browser::*` function

Status: **pr** to iii-hq/workers (`browser`), in pieces after the TLS one: first `engine: remote` with a configured address, then providers that hand one out.

Hosted browsers (Kernel, Browserbase, Steel) give another IP, a region and a signed-in profile, each as a CDP address; `browser`'s engines are all local (`config.rs:22-48`). The per-call `cdp_url` works only in `security_mode: compat`, which the published build does not have (`raw_browser.rs:369-370`, `.deploy/workers.yaml`), drops the network guard and only fetches. Proposed: an `engine: remote` whose browser comes from a provider worker (`<provider>::acquire` answering `{ cdp_url, release_token }`, `<provider>::release` when the last tab sleeps or the worker stops), registered as `llm-router` providers are, driving the remote browser's default context so its profile applies; and local features (upload, downloads, clearing data) that refuse clearly in remote mode. Related: #536, #1107, #1675.

### Let hosted page services sit behind `browser`

Status: **issue** to iii-hq/workers (`browser`).

A hosted service that fetches and crawls pages itself (Firecrawl, Tabstack) ships as a worker beside `browser` with its own ids, and a registry worker that calls `browser::stealthy-fetch` or `browser::crawl` cannot use it; `crawl` does not even pass a `cdp_url` on (`crawl.rs:307-337`). A provider protocol, `browser` escalating to a configured provider when its own tiers fail, keeping `browser::crawl::items` as the way to read a crawl.

### Type a secret by reference

Status: **withdrawn**. Duplicate of "`browser`: type a secret by reference", which carries this ask.

`browser::act` types the text its caller sends (`functions/act.rs:31-34`), so a login typed for an agent passes the password through the agent. A `secret_ref: "secret://NAME"` in place of `text`, resolved by the browser worker as a consumer of that secret and typed only into a page whose origin the secret allows. Snapshots already mask password fields; `browser::evaluate`, `dom::read` and screenshots can still read the value back, and blanking those is the browser worker's to do.

### `secrets`: check the caller on `access`, `set`, `delete` and `import`

Status: **pr** to iii-hq/workers (`secrets`), held for a private report first. _Security._

`secrets::access`, `set`, `delete` and `import` do not read the caller (`functions.rs:181,234,247,315`); only `compare-and-set` and `resolve` do. A check works only if the console's calls can be told from a worker's, and on 0.27.1 they cannot: the console page calls as an anonymous browser connection and the CLI as `<host>:<pid>`, and nothing marks either as the person's in a way a program on the worker port could not copy. So the change needs, first, a mark on a console call that the engine or the console vouches for. The fork's branch `secrets/caller-checks` carries a check on worker names meanwhile. That a worker's name is a claim while the real worker is offline (the README's Limits) is the engine's question: related iii#2050.

### `secrets`: check an unchecked vault's key against a stored value

Status: **filed** [iii-hq/workers#2117](https://github.com/iii-hq/workers/pull/2117), merged as `49f8c16e8`.

Review (11 December): the maintainer comment taken: rebuilt on `main`'s read-only `key_health` from #2134, so `status` writes nothing; every real check passes and CodeRabbit found nothing to act on.

A vault that held values but no key check pinned the first key that loaded, so a wrong key locked the right one out, and `secrets::status` reported a healthy count while every resolve failed. Now a key must open a stored value before its check is recorded, and `status` checks it the same way without writing. A lost key file there reads as `missing`.

### `secrets`: a store behind the vault

Status: **filed** [iii-hq/workers#2180](https://github.com/iii-hq/workers/pull/2180), merged as `4e4acd1f2`. The design-only [#2118](https://github.com/iii-hq/workers/pull/2118) before it was closed.

The vault kept every value in its own encrypted file, so people who keep secrets in a password manager or a cloud secret manager copied them in and kept two copies current. With `backend: {provider: worker, worker: <name>}`, another worker holds the values of new secrets, while names, references, consumer lists, caller checks and events stay in `secrets`. Same pattern as `storage`'s `provider: worker` (#2114). [#3333](https://github.com/iii-hq/workers/pull/3333) adds the first such worker, `onepassword`, which keeps them in a 1Password vault.

### `secrets`: let the backend list the references the vault holds for it

Status: **filed** [iii-hq/workers#2615](https://github.com/iii-hq/workers/pull/2615), merged as `af78ab67e`. Follows [#2180](https://github.com/iii-hq/workers/pull/2180). [#2694](https://github.com/iii-hq/workers/pull/2694), merged as `2df3debce`, gives each failure of that call its own message with the next step.

A backend can finish writing an item after the call timed out, and a failed vault save can leave an item behind. The `secrets::backend-references` function gives the configured backend, and no other caller, the references the vault currently holds for it, so it can compare them with its inventory. The answer carries no secret names, values or consumer lists. If the vault file is missing at startup, the worker can create an empty vault. An empty list or a missing reference alone never proves that an item is safe to delete.

### `approval-gate`: ask a policy function, and keep a floor no mode lifts

Status: **filed** [iii-hq/workers#2116](https://github.com/iii-hq/workers/pull/2116), merged as `eb6f37f6a`.

Review (11 December): both maintainer comments taken (`f966892a3`): an unreadable `--config` is told from an omitted one, and a malformed policy answer is reported without its value.

A `policy` setting names a function the gate asks about a call none of its inline rules match; `never` and `always_ask` are checked before modes, grants and rules. Its spec described the consult; 1.1.13 had only inline patterns.

### `approval-gate`: choose which callers may decide

Status: **filed** [iii-hq/workers#2519](https://github.com/iii-hq/workers/pull/2519), open.

The proposed `deciders` setting lists the worker names allowed to resolve pending calls or change approval rules. The gate checks the caller name supplied by the engine. Identifying the person using that worker requires a separate check.

### `approval-gate`: a receipt for a person's allow, spent once

Status: **filed** [iii-hq/workers#2520](https://github.com/iii-hq/workers/pull/2520), open. Builds on #2519.

The proposed gate keeps a copy of a held call in memory. When a person allows the call, the gate issues a receipt for that session, function and set of arguments before releasing it. The handler calls `approval::receipt::consume` to check the approval. Only one call can spend the receipt. Automatic approvals issue no receipt.

[`person-approval`](../packages/person-approval) checks the receipt before a handler acts. The fork also supports signed answers with `--receipt-key`. When configured with the public key, the handler asks for a signed answer and verifies the Ed25519 signature over the call, its nonce and the time the receipt was spent. That extension is outside #2520.

### `approval-gate`: say on the pending record that a person allowed it

Status: **withdrawn**. A duplicate of “a receipt for a person's allow, spent once” above, which builds the same guarantee with a receipt for exactly the arguments, spent once, instead of a flag on the record.

A function that spends money (`migros::checkout::place`) wants to run only when a person allowed that very call, not merely because the gate let it through. Today nothing tells it: the harness puts only the session on the released call, and `approval::resolve` calls `harness::function::resolve` first, then deletes the record, then emits `approval::on-pending-resolved` (`approval-gate/src/functions/resolve.rs`), so the event comes after the call has run. The pending record does still exist while the released call runs, but it looks the same whether the person has decided or not. The change: before releasing an allowed call, `resolve` stores `decision: { outcome: "allow", decided_at }` on the record (and compares the stored record, not the read one, when it checks for a follow-up hold), so `approval::list-pending` and `approval::get-pending` show the decision while the call runs. `migros` refuses every spending call until a record carries it.

### `approval-gate`: bind a decision to a person's device

Status: **pr** to iii-hq/workers (`approval-gate`, and the console's approval card), after the receipts change. _Security._

`approval::resolve` records a person's decision. The proposed `deciders` setting in #2519 lets it accept only the callers the gate's configuration names, such as the console's and the CLI's, recognised by the name the engine gives the call. A name is not an identity, so what makes a decision a person's is a check on the device they decide on: the console session, and a passkey (WebAuthn) assertion over the call's digest, which the gate verifies before it issues a receipt. Until then, "a person approved" means "someone at a console the engine trusts approved".

### A stock worker: reported privately

Status: **pr** to iii-hq. _Security_: held for a private report; nothing about it is written here.

### `harness`: a held call's release, reported privately

Status: **pr** to iii-hq/workers (`harness`). _Security_: held for a private report; nothing about it is written here.

### `iii-browser-sdk`: a page connects under a name its host chooses

Status: **pr** to iii-hq/iii (`sdk/packages/browser`, engine registration).

A call from a console page arrives with a worker name of `browser:` and random characters, new on every connection, so no worker can name the console among the callers it trusts (approval-gate's list of who may record a person's decision cannot name it without naming every browser connection). A `workerName` option on the browser SDK's `registerWorker`, which the console sets, and an engine that keeps names reserved for a running worker's own pages, would let a worker trust the console by name.

### `approval-gate`: let a hold lapse

Status: **pr** to iii-hq/workers (`approval-gate`): the sweep its own spec describes.

The agentic spec's expiry sweep (`expires_at`, `approval::sweep`; `tech-specs/2026-06-agentic/approval-gate.md:242-274`) is not in the shipped worker: a held call never lapses.

### `claude-code`: its approval gate asks a function that exists

Status: **pr** to iii-hq/workers (`claude-code`); after checking it does not collide with #1944, which touches the same file.

With `approval_gate: true`, the `claude-code` worker asks `policy::check_permissions` before every tool call and denies on any failure (`claude-code/src/run.ts:251-266`), but no worker registers that function (only an older spec names it), so every tool call is denied as "approval gate unreachable". `approval-gate` has `approval::evaluate`, which runs the gate's own decision ladder without writing a pending record. Asking it instead, with `allow` passing and anything else denied with the gate's reason, makes the option work; holding a call for a person through `harness::ask` is a later piece. Running Claude Code and Codex as harnesses needs nothing of ours: `acp-client` already offers them (`acp-claude`, `acp-codex`) to `harness::send`, with their permission prompts as `harness::ask` cards.

### `approval-gate`: a question a worker asks

Status: **pr** to iii-hq/workers (`approval-gate`): an `approval::request` a worker can call, listed and answered beside held calls.

The pending list holds only calls the harness held for an agent (a session, a turn, a call id); a worker cannot add a record, and the answer is allow or deny. A question an automation asks ("send this reply?", with options or typed text, answered days later) has no stock home, so `iii-effect-flow` hands each question to a function its author names (`askWith`). A request with a key, a title, options and the function to call with the answer, in the same list and console, would give a flow the stock place. Related: [`control-plane`: show what waits for a person](#control-plane-show-what-waits-for-a-person).

### `workflow`: automations that are not agents

Status: **issue** to iii-hq/workers (`workflow`): whether the orchestrator should run plain steps is theirs to decide before any code; its function node is limited to `fp::` transforms on purpose.

The stock `workflow` worker (0.3.16) runs a graph of agent sessions; a function node takes only `fp::` value transforms ("The call runs without a session, so no approval gate or pre-call hook would see another function"). Offered "when a mail arrives, draft a reply, ask me, remind me once, send it" and "read a batch three at a time, retry, honour a hold" on a scratch engine, it refused function nodes calling anything else, and every other node costs a model turn. Plain automations on it would need: a node that calls any function with the run as caller, so the rules see it; retries on failure, not only on timeout; a wait until a time; a wait for an event or a person's answer, carrying a value; a start from an event, keyed by the source's id; holds and concurrency caps across runs; ended runs kept longer than 24 hours; and parked time not counted toward `timeout_ms`. Meanwhile automations are workers on `iii-effect-flow`, over stock `state`, `cron` and `configuration`, beside a stock `workflow` on the same engine. Nothing of ours waits on this.

### `harness`: a ceiling on every session's list

Status: **pr** to iii-hq/workers (`harness`).

`default_functions` applies only to a session that brings no list; `harness::send` with `options.functions` takes that list as it comes (`send.rs:1982-1996`). The console sends `allow: ["*"]` with a deny list built from the gate's rules, and any other client can send `["*"]` alone. A configured `max_functions` every list is narrowed to, as a profile's `functions_policy` and `side_chat_functions` already narrow theirs.

### `harness`: a hook that fails closed

Status: **issue** to iii-hq/workers (`harness`). _Security._

Harness hooks are observers; when the hook's worker goes, its observer is disposed after the engine's grace period and the hook is skipped, whatever its `on_error` says (`hooks/runner.rs:1256-1262`, `observer/config.rs:27,60`). A hook marked required should hold every call while it is away.

### `control-plane`: show what waits for a person

Status: **pr** to iii-hq/workers (`control-plane`).

A call `approval-gate` holds shows as a card in the chat it came from; `approval::list-pending` lists them all, and control-plane's "Needs you" reads `harness::ask::list` and kanban questions but not that. Reading it there, with a link to each chat, gives a person one place to answer.

### `memory`: recall from sources it does not own

Status: **issue** to iii-hq/workers (`memory`).

`memory` searches only what it stores (`config.rs:26`: `data_dir` is its only store setting), so a person's own notes cannot take part without being copied in, where extraction and consolidation may retire them. In the shape `judge` uses: a source registers `memory-<source>::recall { query, limit }` answering cited hits; `memory::recall` and its hook fan out and merge them, read-only. `markdown-notes` here would offer `memory-markdown-notes::recall`.

### `ade`: let a configuration form ask Settings to close

Status: **filed** [iii-hq/workers#2434](https://github.com/iii-hq/workers/pull/2434), merged as `4f602d3f3`.

Opening a workspace pane leaves Settings open. A configuration form can call `props.requestCloseSettings?.()` to request the same unsaved changes check as the Close button. The check waits for the latest draft, including edits submitted in a React transition. Cancelling keeps the draft.

### `ade`: list worker settings without a registered form

Status: **filed** [iii-hq/workers#2443](https://github.com/iii-hq/workers/pull/2443), merged as `f3b283786`.

Settings lists a worker's configuration even when the worker provides no form. The entry can be found by name and description, and a notice explains why the editor is unavailable. Editing and field search still require a form.

### `ade`: tell a worker page when its pane is visible

Status: **filed** [iii-hq/workers#2436](https://github.com/iii-hq/workers/pull/2436), merged as `e71fdf9a5`.

Switching tabs inside a pane leaves inactive pages mounted. A page can check `props.visible === false` to dismiss a dialog or pause work when its tab or column disappears. Older consoles omit `PageRenderProps.visible`. Browser tab visibility and window focus are independent.

### `ade`: focus a page that loads after its pane

Status: **filed** [iii-hq/workers#2437](https://github.com/iii-hq/workers/pull/2437), merged as `b1086d240`.

After a reload, ADE waits for the saved layout, then gives the visible page up to five seconds to mount its `data-autofocus` target. `PageScroll` marks the scrollable column so PageDown works without a click. Moving focus or interacting with the page cancels the wait.

### `ade`: show deployment notes beside registry updates

Status: **filed** [iii-hq/workers#2453](https://github.com/iii-hq/workers/pull/2453), merged as `566232595`.

An operator can explain why a deployment still uses an older version. The Workers page shows a note from an optional `package-updates` worker when the container, running version and update target match a single report entry. The note leaves version selection and the Update action unchanged.

### `ade`: respect Directory settings when looking for providers

Status: **filed** [iii-hq/workers#2569](https://github.com/iii-hq/workers/pull/2569), merged as `565304253`.

ADE checks the current project's Directory settings before searching the registry for providers. If automatic search is off or the setting cannot be determined, the console explains why and offers a one-time search.

### `ade`: a form from the schema

Status: **issue** to iii-hq/workers (`ade`).

The console (now the `ade` worker) requires a registered form for every entry and generates none from the schema (`WorkerEditor.tsx:44-49`, #1126, on purpose), so a worker with a schema and no form of its own cannot be edited where people look. A design question: a generic form as the fallback. Related: #271.

### `tailscale`: administer the tailnet through the admin API

Status: **filed** [iii-hq/workers#2176](https://github.com/iii-hq/workers/pull/2176), merged as `e1fe0cd36`. It covers devices, the API client and credentials.

Stock `tailscale` drove one node's CLI, and nothing reached the admin API. `tailscale::devices::*` manages the tailnet's devices through it, with the credential from `auth::get_token` or an OAuth client by `secret://` reference. [Auth keys and OAuth clients](#tailscale-create-auth-keys-and-oauth-clients-by-reference) and [DNS, users and settings](#tailscale-manage-the-tailnets-dns-users-and-settings) have their own pull requests. Access policy validation, stale ETag checks and rollback are filed as [#2760](https://github.com/iii-hq/workers/pull/2760), open. The generic `api::get` and `api::call` functions remain specific to the fork.

### `tailscale`: create auth keys and OAuth clients by reference

Status: **filed** [iii-hq/workers#2603](https://github.com/iii-hq/workers/pull/2603), merged as `f972c3549`. Follows [#2176](https://github.com/iii-hq/workers/pull/2176).

`tailscale::keys::list`, `get`, `create` and `delete` manage auth keys and OAuth clients. `keys::create` stores the new value in `secrets` and returns `secret://NAME`, never the value. It checks that `secrets` can take the value before it creates the key. When it cannot tell whether a key was created, the error says so and it does not retry.

### `tailscale`: manage the tailnet's DNS, users and settings

Status: **filed** [iii-hq/workers#2613](https://github.com/iii-hq/workers/pull/2613), merged as `6123f3a24`. Follows [#2176](https://github.com/iii-hq/workers/pull/2176).

`tailscale::dns::config::*`, `users::*` and `tailnet::settings::*` read and change the DNS, users and settings of the whole tailnet. Setting the DNS configuration requires every field, since the API replaces all of it; a settings change sends only the fields it is given. When a change applied but reading it back failed, the call still succeeds and says so, so a caller repeats the read and not the change.

### `tailscale`: egress routes through an exit node

Status: **filed** [iii-hq/workers#2776](https://github.com/iii-hq/workers/pull/2776), open. Builds on [#2663](https://github.com/iii-hq/workers/pull/2663).

An egress route sends one program's traffic out through a fixed exit node, while the host's own Tailscale stays as it is. Each route is a userspace `tailscaled` with its own node, behind a loopback proxy that forwards only while the exit node is online and in use. The pull request names the two moments in which traffic can still leave from the host. Three follow-ups build on it: a route can make its node's auth key ([#2780](https://github.com/iii-hq/workers/pull/2780)), a locked route stays as it is until the worker restarts ([#2796](https://github.com/iii-hq/workers/pull/2796)), and the worker's page shows the routes and chooses their exit node ([#3000](https://github.com/iii-hq/workers/pull/3000)).

### `tailscale`: whois reports what the policy grants a caller

Status: **filed** [iii-hq/workers#2599](https://github.com/iii-hq/workers/pull/2599), merged as `95e0b226d`.

`tailscale::whois` takes an optional app capability name and returns the values the tailnet policy grants the calling machine under it, as `capability_grants`. A capability that is not granted is an empty list. A service on the node can then decide what a caller may do from the tailnet policy alone.

### `rbac-proxy`: run several proxies on one engine

Status: **filed** [iii-hq/workers#2514](https://github.com/iii-hq/workers/pull/2514), merged as `5794053f8`.

The `--instance <name>` option gives each proxy its own status and event handler IDs so it can apply changes to its own configuration. An unnamed proxy keeps the existing IDs.

### `rbac-proxy`: stop a second proxy whose function IDs are in use

Status: **filed** [iii-hq/workers#2606](https://github.com/iii-hq/workers/pull/2606), merged as `9d35138f4`. Follows [#2514](https://github.com/iii-hq/workers/pull/2514).

A second proxy started without an instance name of its own stops at startup with an error that names `--instance`. Before, it reported ready but never applied changes to its own configuration. A proxy that loses its IDs or worker name over a reconnect logs the error and keeps its listener open.

### `rbac-proxy`: limit the lifetime of authenticated sessions

Status: **filed** [iii-hq/workers#2515](https://github.com/iii-hq/workers/pull/2515), merged as `7a0d2f12d`.

The optional `rbac.session_max_age_ms` setting closes worker and telemetry connections after a set time. Clients authenticate again when they reconnect, so changes to their grants take effect.

### `rbac-proxy`: say how long a worker is away after its session expires

Status: **filed** [iii-hq/workers#2592](https://github.com/iii-hq/workers/pull/2592), merged as `8b2a3bcd7`. Follows [#2515](https://github.com/iii-hq/workers/pull/2515).

Documentation only. A worker's functions are gone from the moment its session expires until its SDK reconnects. The README gives the default wait: about 1 second in the Node.js, browser, Python and Go SDKs and 2 seconds in the Rust SDK, plus the time to authenticate again. Sessions opened together also expire together.

### `rbac-proxy`: include the peer port in authentication requests

Status: **filed** [iii-hq/workers#2516](https://github.com/iii-hq/workers/pull/2516), merged as `468e3a177`.

The `peer_address` field gives the auth function the TCP peer's IP address and port. A local forwarder can use that pair to identify the connection. The existing `ip_address` field still contains just the IP address.

### `mesh`: a machine on the hub's tailnet joins without a code

Status: **withdrawn**. iii deprecated the `mesh` worker in [iii-hq/workers#2541](https://github.com/iii-hq/workers/pull/2541), merged as `63bd4abf5`: it gets no new releases.

Mesh admits by code or token only. With `tailnet_join`, a client set to `join: tailnet` asks the hub, which asks its own Tailscale node who is at the other end of the connection (`tailscale::whois`) and admits a machine the policy grants `iii.dev/cap/mesh` `{"join": true}` (or an untagged machine of a listed owner), handing it a single-use token.

### `console-ui`: serve a Node worker's page in one call

Status: **pr** to iii-hq/workers (`packages/console-ui`).

A Rust worker serves its console page with one call to the shared crate (`ConsoleUi::new(..).script(..).style(..).register(&iii)`, `crates/console-ui/src/lib.rs`); a Node worker writes the `<worker>::ui-content` function and one `ade::ui::asset` observer per file by hand (`control-plane/src/worker.ts:557-590`), and so did our gateway. `consolePage` in `iii-effect` does it for ours (`packages/iii-effect/src/console-page.ts`). The Node equivalent belongs beside the Rust crate, as a helper in `@iii-dev/console-ui`'s Node half, so every Node worker serves its page the same way.

### `console-ui`: a secrets field that takes a file and keeps its name to itself

Status: **issue** to iii-hq/workers (`packages/console-ui`, `SecretKeyField`).

`SecretKeyField` keeps a typed or pasted value in the secrets worker, with only `secret://NAME` reaching the page. It takes no file (a PKCS#12 certificate, a key file), and it shows the person the name the value is kept under ("Paste your INPUT__…"), whatever `label` says. So connect's page uses fields of its own and hands the value to `connect::inputs::set`, which writes the secret for connect alone (`workers/connect/README.md`, "A person's secret in a request"): there a person's value crosses a function's input. A file mode on the field (`accept`, a size cap, the bytes written base64 under the name given) and a placeholder drawn from `label` would keep it out of every function's input.

### `console-ui`: an escaped comma in a page's sheet

Status: **pr** to iii-hq/workers (`packages/console-ui`, `build-worker-ui.mjs`).

`assertScoped` splits a selector list at every comma outside parentheses, an escaped one in a class name too: Tailwind writes `[&>[role=checkbox],[role=radio]]:mt-px` as `.…\[role\=checkbox\]\,\[role\=radio\]…`, and the check refuses the half after the comma as an unscoped selector, though the rule is scoped. `splitSelectors` should keep the character after a backslash. `console-blocks` writes those commas as their hex escape (`\2c `) once esbuild has bundled the sheet, before the check reads it (`packages/console-blocks/src/scope.ts`, `commasEscaped`).

### `ade`: scope a page's calls to its own worker

Status: **issue** to iii-hq/workers (`ade`).

A page's engine client, `host.iii`, calls any function by id: a page keeps to its own worker's functions by convention only, iii's own pages included, and so does `iii-effect-ui`'s `consoleWorker`. A client scoped to the page's worker (its functions, plus the ones it names when it registers) would make a page unable to reach what it was not written for. Whether a page should be scoped, and how it names what else it calls, is the console's design: an issue first.

### `ade`: tell a function which worker's page called it

Status: **issue** to iii-hq/workers (`ade`).

A console tab is one connection named `browser:<random>`, and every page in it calls through that connection, so a function cannot tell its own worker's page from another worker's page; and any connection may name itself `browser:` too. The engine's one refusal, `private: true`, refuses the page along with every other caller (measured on iii 0.27.1 with `ade` 1.11.10). So nothing lets a worker's page call a function while other workers cannot, and MCP Apps' `visibility: ["app"]` only hides a function from the model in MCP hosts. `callers: "app"` in `iii-effect` (`packages/iii-effect/src/caller.ts`) admits the worker and any `browser:` caller as a workaround. What would close it: the console naming the page's worker on each call a page makes (in the call's caller, set by the engine for a connection the console opened, not by the page), so a function can admit its own page alone. Whether pages get that, and in what shape, is the console's design: an issue first, beside [scoping a page's calls](#ade-scope-a-pages-calls-to-its-own-worker).

### `github`: take the token by reference

Status: **filed** [iii-hq/workers#2110](https://github.com/iii-hq/workers/pull/2110), merged as `865b5aa`.

The worker passed its configuration's `token` to `gh` as written, so a `secret://` reference reached `gh` as the token. The pull request resolves it through `secrets`, keeps a resolved token through a secrets outage for at most ten minutes after it was last confirmed, and asks GitHub again whose the token is when it changes (both from review). Released in `github` 0.6.2.

### `github`: more than one account

Status: **pr** to iii-hq/workers (`github`).

One worker acts with one token; a second account needs a second process with its own namespace and configuration name (`configuration.rs:30-38`), and every caller must name that namespace. A map of named tokens and an optional `account` on each function, as `gh auth switch` does for one `gh`, in the shape #2111 uses for Slack workspaces.

### `github`: setup that writes another worker's settings

Status: **pr** to iii-hq/workers (`github`).

`github::setup::enable-http-listener` changes the `http` worker's configuration entry (`webhooks/setup.rs:521-555`, `configuration::set`), and `enable-webhooks` changes its own (`:586-598`). Its permissions file leaves both at the needs-approval default, so where no approval gate runs, an agent may call them, and one denied `configuration::*` changes another worker's settings through them. Setup that edits configuration is an operator's step: denying `github::setup::enable-*` to agents in the worker's `iii-permissions.yaml` (as it denies the internal hooks), and saying so in the README, would make that the default rather than something each deployment has to add. Why upstream: only the worker's own permissions file can make it the default.

### `github`: limits on the `gh` passthrough

Status: **pr** to iii-hq/workers (`github`).

`github::exec` hands any argv to `gh` (`functions/passthrough.rs`): `gh auth token` prints the worker's token, and commands such as `gh run download` or `gh release download` write files on the worker's host. Its permissions file holds it for approval, which holds nothing where no approval gate runs. Refusing `auth` and the commands and flags that print a token or write files, unless a setting allows them, would keep the token inside the worker by default. Why upstream: only the worker sees the argv it runs.

### `slack`: a person, several workspaces, tokens by reference

Status: **filed** [iii-hq/workers#2111](https://github.com/iii-hq/workers/pull/2111), merged as `2a419786a`.

`as_user` on every typed function and `user_token` on its own, token fields that take `secret://`, named workspaces, `users::conversations` and `files::download`.

### `slack`: Socket Mode, bridge identity and configuration status after a reload

Status: **filed** [iii-hq/workers#2356](https://github.com/iii-hq/workers/pull/2356), merged as `ddc84a435`.

A Socket Mode connection being replaced stops acknowledging new work. The bridge keeps the identity fetched for the current bot, and the status check tests the same configuration it reports.

### `email`: log in with OAuth

Status: **filed** [iii-hq/workers#2112](https://github.com/iii-hq/workers/pull/2112), merged as `37fa10ed7`.

Review (11 December): both maintainer comments taken: OAuth refused without STARTTLS (`1b3b0fa9e`), a refused token retried only with another token (`d411ffa89`).

`email` accepts `{ type: "oauth", username, access_token }` from `auth::get_token` and logs in with XOAUTH2 for IMAP and SMTP, so Gmail and Microsoft 365 accounts work without app passwords.

### `web`: fetch a large file to storage, streamed

Status: **pr** to iii-hq/workers (`web`).

`web::fetch` hands a body back in its answer and stops at `max_response_bytes`, at most 5 MiB, truncating larger bodies with `bytes_truncated` rather than failing (its README, "Request fields"). A file of hundreds of megabytes, such as an audiobook a person owns, cannot come through it, so `audible` fetches it itself with the same address guard (`packages/address-guard`) and streams it to disk. A `web::download` that streams the body into a `storage` object by signed PUT, with the same checks on every redirect, a size cap, and the object's key and size in the answer, would let a worker take a large file from the stock worker instead.

### `storage`: a bucket another worker serves

Status: **filed** [iii-hq/workers#2114](https://github.com/iii-hq/workers/pull/2114), merged as `d85f170a4`.

Review (11 December): both maintainer comments taken: a put whose reported size disagrees is refused (`93b239bd1`), an oversized body refused before decoding (`6629eb07b`).

A `provider: worker` bucket forwards `getObject` and the rest to `<worker>::storage::*`, so Google Drive, Dropbox or OneDrive can be a bucket every worker reads and writes by key. `google-drive` implementing it is the next step on our side.

### `web`: require public destinations per request

Status: **pr** to iii-hq/workers (`web`).

An icon fetch needs public destinations even when other calls may use loopback. With `public_only: true`, `web::fetch` checks all resolved addresses before connecting directly to a checked address on each hop. A completed fetch carries `public_only: true`. A refusal carries `not_public` and the zero-based hop. Callers check the registered request schema before sending a URL because older workers may ignore an unknown field.

### `web`: a worker that reads pages for `web::fetch`

Status: **filed** [iii-hq/workers#2383](https://github.com/iii-hq/workers/pull/2383), merged as `401dfba36`.

`web::fetch` is the one way an agent or a registry worker reads a link, and it reads HTML only: a PDF or an office file comes back as bytes, a page drawn in script as an empty shell, a video as its player page. An optional `page_reader` setting names a worker; for a plain page-reading request (`format` `markdown` or `text`, a GET with no body that follows redirects, without the DOM options or credentials) `web` checks the link against its guard and asks `<worker>::web::fetch` with the link, the format, the method, the caller's content-negotiation headers, `offset` when the caller pages, `fresh: true` on a first window (the key takes any value, as `web` always accepted it; only `true` acts), the resolved `max_bytes` and its share of `timeout_ms`, and nothing else. The reader answers with a `web::fetch` envelope (with what it read under `reader`: kind, site, author, date, length, whether complete or paywalled, warnings, passed on field by field, taking what the body leaves of `max_bytes`), a `timeout` while it is still reading, a failure with its own code, or `{ "pass": true }`; a pass, a reader that is not running, a failure, a failed or late call and a reply of another shape fall back to the plain fetch in the time left, all but a pass and a reader not running with `reader_error: { error, message }` beside its answer, and a request whose caller is the reader is never forwarded. Unset, `web` is unchanged. The same change adds an optional `offset` to page reads, so a long text is read in `max_bytes` windows with `next_offset`, counted in bytes of UTF-8 and cut on character boundaries; it goes to the reader too, whose answers are marked `page_reader: true`, since its offsets count in its own text. Past `offset` 0, a reader that fails, runs late or answers with no envelope leaves an error rather than the plain fetch, whose window would come from another text; a pass still leaves the plain fetch. Same shape as `storage`'s `provider: worker` (#2114). [#3346](https://github.com/iii-hq/workers/pull/3346) adds such a worker for iii, `reader`, which gives PDF, office and EPUB files as text. Pages that only their scripts fill are left to `web` there; our own `reader` reads those too.

### Choose which gateway tools `mcp-server` offers

Status: **filed** [iii-hq/workers#2417](https://github.com/iii-hq/workers/pull/2417), merged as `c3a5b5946`. Closed [#2254](https://github.com/iii-hq/workers/issues/2254).

The `tools` setting selects the gateway tools a client can discover and call. Omitting it keeps all tools available. Setting `allow_void: false` disables fire-and-forget calls. The same settings apply to initialization instructions, discovery and dispatch.

### Limit `mcp-server` reads per client

Status: **filed** [iii-hq/workers#2418](https://github.com/iii-hq/workers/pull/2418), merged as `ca94a06fd`.

On Unix, the optional `--restricted` mode serves a read-only HTTP endpoint on loopback. Search, describe and call use the client's current grant to narrow the operator's list of readable functions. The default gateway is unchanged.

### `mcp-server`: tell a restricted client why a read was refused

Status: **filed** [iii-hq/workers#2512](https://github.com/iii-hq/workers/pull/2512), merged as `b124a30bf`. Follows [#2418](https://github.com/iii-hq/workers/pull/2418).

When the operator's guard denies a read with a reason, such as a daily limit and when it resets, the client gets that reason as one line. Before, it got only a general refusal and could not tell a limit from a missing permission. The whole refusal is at most 500 characters.

### `mcp-server`: say why a restricted search found little

Status: **filed** [iii-hq/workers#2610](https://github.com/iii-hq/workers/pull/2610), merged as `95b31f788`. Follows [#2418](https://github.com/iii-hq/workers/pull/2418).

On the restricted endpoint, a `note` explains why a search returned few or no results without revealing whether functions outside the client's grant matched. Without a namespace, a ranking failure is an error if no name matches. With `namespace` set, every permitted function of that worker matches even if ranking fails. The server takes ten matches per page, omits any it cannot describe and counts those omissions in the `note`.

### `mcp-client`: keep MCP Apps views and typed results

Status: **filed** [iii-hq/workers#2108](https://github.com/iii-hq/workers/pull/2108), merged.

Merged on 8 December 2026 (`0399dc8`); released in `mcp-client` 0.2.3. What it does is [below](#mcp-client-keep-mcp-apps-views-and-typed-results-1).

### `mcp-client`: sign in without pasting the callback

Status: **filed** [iii-hq/workers#2113](https://github.com/iii-hq/workers/pull/2113), merged as `d05f4e9ec`.

Review (11 December): the maintainer comment taken: the README says the callback needs a private network, not an exposed port (`0c46c6a53`).

`III_MCP_CLIENT_PUBLIC_URL` puts the redirect URI where browsers reach the http worker, so a sign-in from another machine comes back to the engine.

### `mcp-client`: request offline access during OAuth sign-in

Status: **filed** [iii-hq/workers#2438](https://github.com/iii-hq/workers/pull/2438), merged as `7f033200c`.

Google requires `access_type=offline` to issue a refresh token. An OAuth scope alone cannot request it. The `authorize_params` field accepts only `access_type` with `offline` and `prompt` with `consent`, `select_account` or both. The settings page preserves those options on save. A mock authorization server exercises token expiry with and without offline access.

### `mcp-client`: manage multiple OAuth accounts for one server

Status: **filed** [iii-hq/workers#2446](https://github.com/iii-hq/workers/pull/2446), merged as `0a63a4fcd`.

A configured worker can add and remove individual HTTP OAuth accounts without rewriting the console's server map. Each account keeps its own session and approval. A server template can limit the scopes requested at sign-in and renewal. Account management is off by default.

### `mcp-client`: sign requests per call through a credential provider

Status: **pr** to iii-hq/workers (`mcp-client`).

AWS's managed MCP server takes requests signed with SigV4, as a role chosen per call, with credentials that last hours. `mcp-client`'s `auth` is one fixed credential per server entry (`bearer`, `client_credentials`, `oauth`), so it cannot carry such a server. The change: an `auth` kind `provider` that names a function (`{"type": "provider", "function": "<id>", "args": {…}}`) which `mcp-client` calls for every outgoing request with the request's method, URL, headers and a body digest, and whose answer (headers to add) it sends as they are; the provider keeps the credential and signs, so `mcp-client` never holds it. The provider also gets the call's `_meta`, so one entry can sign as the account and role a call names rather than one entry per role. The transport seam is rmcp's `StreamableHttpClient` (a signing wrapper around the `reqwest` client, chosen in `open_http`). With it, and SigV4 signing in `connect`, stock `mcp-client` could carry AWS's server as the role a call names; without it, the `aws` worker has a small MCP client of its own (`workers/aws/src/mcp.ts`).

### `provider-anthropic`: list only Anthropic's models from a multi-vendor gateway

Status: **filed** [iii-hq/workers#2109](https://github.com/iii-hq/workers/pull/2109), merged.

Merged on 8 December 2026 as `12cf669`; released in `provider-anthropic` 1.4.0.

### `provider-anthropic`: honour `response_format` with structured outputs

Status: **filed** [iii-hq/workers#2120](https://github.com/iii-hq/workers/pull/2120), merged as `df20e5202`.

When a harness turn requests JSON without a schema, the harness falls back to `submit_result`.

`provider-anthropic` ignored `response_format` and declared no structured output for any model, so the router refused it for every Claude model. The Messages API's `output_config.format` constrains the reply to a JSON schema; the pull request sends it, counts it in `count_tokens`, and reads the capability from `/v1/models`. Lets Effect's structured generation run through the router on Claude.

### Word timings and voice settings in `provider-elevenlabs`

Status: **filed** [iii-hq/workers#2412](https://github.com/iii-hq/workers/pull/2412), merged as `d2ff45c18`.

A reader can highlight each word as it plays. `provider::elevenlabs::speak` takes per-request voice settings, returns word timings when asked with `words: true`, and reports the audio duration and billed characters when it can tell them.

### Distinguish documented model inputs from provider support

Status: **filed** [iii-hq/workers#2444](https://github.com/iii-hq/workers/pull/2444), merged as `139c5db33`.

The `inputs` field records what a model accepts by route, input kind and transport. A provider build separately advertises which combinations it maps to vendor requests in its stream function's `chat_inputs` metadata. Missing information leaves support unknown.

### Reject unsupported audio, video and document blocks before dispatch

Status: **filed** [iii-hq/workers#2611](https://github.com/iii-hq/workers/pull/2611), merged as `1b0b7e936`. Follows [#2444](https://github.com/iii-hq/workers/pull/2444).

The chat schema defines `audio`, `video` and `document` blocks. No chat provider maps them yet, so the router refuses a request that holds one before it chooses a provider, and names the block by its path. Direct calls to a provider's stream and token count refuse them too.

### List voices and return speech timings through the router

Status: **filed** [iii-hq/workers#2423](https://github.com/iii-hq/workers/pull/2423), merged as `b03ec199c`.

`router::voices::list` gathers voices from providers that offer them. `router::speak` forwards voice settings and can return the audio duration, word timings and number of characters billed. Set `words: true` to request word timings.

### Pass language and speed through `voice::speak`

Status: **filed** [iii-hq/workers#2413](https://github.com/iii-hq/workers/pull/2413), merged as `20ae39590`.

`voice::speak` forwards the caller's optional language and speed to `router::speak`. Omitting both leaves the request unchanged.

### Choose a speech preset for each language

Status: **filed** [iii-hq/workers#2414](https://github.com/iii-hq/workers/pull/2414), closed: it is part of [iii-hq/workers#2415](https://github.com/iii-hq/workers/pull/2415), open.

Named speech presets and the choice of preset for each language live in one `voice` configuration entry, so callers can share the same settings.

### Manage speech presets on the voice page

Status: **filed** [iii-hq/workers#2415](https://github.com/iii-hq/workers/pull/2415), open. Includes #2414.

The proposed Voices section lets a person choose presets, voices by language and playback speed on the worker's console page.

### Use a dictionary for recognition and pronunciation

Status: **filed** [iii-hq/workers#2416](https://github.com/iii-hq/workers/pull/2416), open.

When a worker offers `dictionary::list`, `voice` can use its entries to hint at likely words, correct transcription mistakes and respell words before speaking. [#3157](https://github.com/iii-hq/workers/pull/3157) lets a caller of `llm-router` give the names and terms a recogniser should listen for.

### Let a provider's upstream request carry its trace

Status: **pr** to iii-hq/workers (`provider-anthropic`, `provider-openai`).

Both send their request to `api_url` with a plain client and no `traceparent` (`provider-anthropic/src/upstream.rs:91-96`, `provider-openai/src/upstream.rs:68`), so whatever serves `api_url` (our `gateway`) cannot join the harness's trace. The Rust helpers have `inject_traceparent`; the context has to be captured before the spawned task. Opt-in, since it goes to third parties.

### Stop retrying a subscription's usage limit through a gateway

Status: **filed** [iii-hq/workers#2442](https://github.com/iii-hq/workers/pull/2442), merged as `9a1742f64`.

`provider-anthropic` and `provider-openai` reported a used-up plan's 429 as a plain `rate_limited`, which the router retries unless it carries `usage_limit`. Pointed at a gateway that forwards a subscription account's answer, a used-up plan was retried as if it were a burst. Both now report `usage_limit`, with the reset when the answer gives one, on the vendors' own signals: Anthropic's 429 with `anthropic-ratelimit-unified-status: rejected`, and OpenAI's 429 of type `usage_limit_reached`. Every other 429 is classified as before.

A gateway has to let those signals through. CLIProxyAPI (read at v8.1.20) forwards OpenAI's error body unchanged, but Anthropic's headers only with `passthrough-headers: true`, which is off by default. Its own `model_cooldown` answer is still retried on the OpenAI surfaces. On the Anthropic surface a cooldown of Claude accounts can carry the same `rejected` headers, so with `passthrough-headers: true` it is reported as `usage_limit`, and without it, it is retried.

### A server for `auth::get_token`

Status: **filed** [iii-hq/workers#3360](https://github.com/iii-hq/workers/pull/3360), open.

`email`, `tailscale`, `provider-claude-code` and `provider-openai-codex` ask `auth::get_token` for logins, and no stock worker answers it. The proposed `oauth` worker does: a person signs in to a provider once, or an app uses its client credentials, and the worker keeps the token fresh for the workers its settings name. Another worker can also have a person sign in with `auth::sign_in_for` and learn who it is from the ID token `auth::get_id_token` answers. Only short-lived tokens leave the worker; the renewal token and the app's secret stay in `secrets`. Related: #2112.

### `browser`: a proxy per private tab

Status: **filed** [iii-hq/workers#2179](https://github.com/iii-hq/workers/pull/2179), merged as `20994871c`.

`browser::sessions::start` accepts `proxy` and an optional `proxy_bypass` for incognito tabs. The proxy must appear in `allowed_proxies`, which defaults to an empty list. This lets [`web-sessions`](../workers/web-sessions) route one account's traffic through its own proxy while other tabs keep their usual network route.

### `browser`: a Chromium supplied by another worker

Status: **filed** [iii-hq/workers#2463](https://github.com/iii-hq/workers/pull/2463), merged as `4699c5b3d`.

The `chromium_provider` setting names a worker such as [`cloakbrowser`](../workers/cloakbrowser). Before launching its shared interactive Chromium, `browser` asks `<worker>::browser::launch` for the build to download, its SHA-256, the launch environment and which switches to add or omit.

### `browser`: the cookies of a tab's context, not only its page

Status: **filed** [iii-hq/workers#2600](https://github.com/iii-hq/workers/pull/2600), merged as `f44529462`.

On Chromium, the `urls` input lets `browser::cookies::list` and `browser::cookies::clear` select cookies for up to 32 HTTP or HTTPS URLs. Other engines refuse that input. A sign-in can span several hosts or set a cookie that only goes to a particular path. With `urls`, a caller can read those cookies without visiting each endpoint, including one that accepts only POST requests.

### `browser`: type a secret by reference

Status: **pr** to iii-hq/workers (`browser`).

To sign in, `web-sessions` types a password through `browser::act { action: "type", text }`. The value crosses the engine in that call, and only `III_DISABLE_TRACE_PAYLOADS` on the browser worker keeps it out of its traces. With `act { action: "type", secret: "secret://NAME" }`, resolved by `browser` through `secrets::resolve` with itself as consumer, the value would never leave the secret store and the browser. Blanking what can be read back (snapshots, evaluation, the live view) still belongs in `browser`.

### `validate_worker`: warn on skill docs and READMEs that depart from the guidelines

Status: **filed** [iii-hq/workers#2178](https://github.com/iii-hq/workers/pull/2178), merged as `9250c8557`.

`validate_worker.py` warns, without failing the job, when the structure of a worker's README or `skills/SKILL.md` departs from the guidelines. [`pnpm check:worker`](iii-way.md) still checks worker documentation in this repository.

### `sandbox-libkrun`: accept `repo` in a local worker's manifest

Status: **filed** [iii-hq/workers#2177](https://github.com/iii-hq/workers/pull/2177), merged as `da50e6bcf`.

The Registry's publishing guide puts `repo:` in `iii.worker.yaml`; the strict key check a local (`path://`) worker passes before `sandbox::build`, `prepare` or `start` (`sandbox-libkrun/src/cli/project.rs:255`, `local_worker.rs:1027`) refused it as an unknown key. Every worker of ours sets `repo`, so one run from its folder in a VM would be refused. The pull request accepts it as publish metadata, never read. The manifest reference still leaves it out ("Docs that disagree with the engine").

## To iii: layers

### Layers for a person's own data

Status: **issue** to iii-hq/workers, one design question for all five.

iii has no layer for a person's tasks, calendar, contacts, music or photos, so a registry worker that wants to file a task, find free time, ask who an address belongs to or play a playlist has to know whose service it is. The proposal is the shape `llm-router` and `judge` already use: a stock worker that names accounts and forwards each call to a provider worker. What each would offer, taken from ours:

- `tasks`: create, list, get, update and complete a task (title, notes, due date, priority, labels, a list). `kanban` is a board for agent work in one `board.json` with no due dates; a store seam on it would fit badly. Ours: `todoist`.
- `calendar`: `agenda` across accounts, `calendars::list`, `free-busy`, `events::get`, `events::create`, `events::respond`. Ours: `google-calendar`.
- `contacts`: `people::search`, `get`, `list`, `create`, `update`, `delete`, `groups::list`, vCard import and export. Ours: `google-contacts`.
- `playback`: devices, state, play, pause, next, volume, queue. Ours: `spotify`.
- `photos`: `add` (bytes inline or from `storage`, album, when and where taken, description), `get`, `list`, `search`, `albums::list`, `create`, `add`, `remove`, and `on-added`. Nothing in iii holds photos: `storage` keeps objects with no date or album, `image-resize` only resizes. Ours is already this layer under the stock-style name `photos` (a bare noun this repository keeps for layers), with `google-photos` behind it serving `google-photos::photos::*`; its backend contract is in `workers/photos/README.md`. If iii ships its own `photos`, ours steps aside: its libraries move behind the stock one, since an engine runs one worker per name.

Ask which, if any, they would want as stock layers, and whether they would name them; until then ours answer under their own ids (`google-calendar::`, `google-contacts::`), so they never collide with a stock one. `photos` is the exception: it takes the name a stock layer would likely take, and gives way to a stock `photos` the day iii ships one.

### A search layer

Status: **issue** to iii-hq/workers.

Nothing in iii searches the web as a function: `web` fetches, `browser` drives a page, and search exists only inside model providers. iii's own agentic material already uses `search::web` as an example id. A stock `search` worker with `search::web` (query, count, sites, dates, and per result nothing, passages or text) and providers behind it chosen per engine (`search-exa`, `search-firecrawl`, a SearXNG one that needs no key). Our `exa` would become its Exa provider and keep `exa::*` for answers with citations.

## To iii: docs

### Clarify scan coverage, Rust path dependencies and read grants

Status: **filed** [iii-hq/iii#2824](https://github.com/iii-hq/iii/pull/2824), merged into `feat/effects` as `3b0c61113` and with [iii-hq/iii#2688](https://github.com/iii-hq/iii/pull/2688) into `0.29.0`, in no release yet.

The reference explains which local Rust dependencies the scanner follows and when incomplete coverage yields `unknown` or `declared`. A credential example shows why permission to read a resource does not by itself grant permission to receive the result.

### Show a workspace registration the scan cannot resolve

Status: **filed** [iii-hq/iii#2904](https://github.com/iii-hq/iii/pull/2904), closed without a merge when its base `feat/effects` was deleted, after [iii-hq/iii#2688](https://github.com/iii-hq/iii/pull/2688) merged that branch into `0.29.0`.

An `fx::check` replay and a reference example for a TypeScript worker that registers one function directly and another through a workspace package with an id the scan cannot read. Only the second gets a missing-registration error and the grade `unknown`.

### Say which Linux build to use on a server

Status: **filed** [iii-hq/iii#2928](https://github.com/iii-hq/iii/pull/2928), closed without a merge: [#2927](#an-allocator-of-its-own-for-the-musl-build) removed its reason.

The install page lists `III_USE_GLIBC` but not when to set it. The proposed paragraph recommended the glibc build on a server, because the musl build took several times the processor time for large answers. That holds up to 0.28.2; with the allocator on `main` both take about the same.

### Docs that disagree with the engine

Status: **pr** to iii-hq/iii (`docs/`), one pull request.

- The configuration page names entries `http`, `state`, `queue`; under Compose they are `default-http` and so on (`using-iii/configuration.mdx:19`). A qualifier and a link to the Compose page.
- The queues page says a subscriber without a `group` "has its own durable queue" (`queues.mdx:595`); it is durable for 30 s after its worker goes.
- The Node SDK reference says an observer's default `id` is "stable across replays" (`sdk-node.mdx:321,1099`) without saying a restarted process gets a new one.
- The engine protocol page lists a Prometheus endpoint on 9464 and metric names ending `.bytes` (`engine-protocol.mdx:33,1485-1489`); the engine refuses `prometheus` (`metrics.rs:80`) and the SDK sends `iii.worker.memory.rss`. The open #2410 repeats the port.
- The manifest page says Compose "reads two fields" (`worker-manifest.mdx:12-16`); it reads `name`, `scripts.start`, `runtime` and `iii_engine_version`, and iii's own manifests use `language`, `bin`, `config` and `targets`, which the page does not list. It also asks for semver ranges in `dependencies`, while all 207 entries in iii's manifests are `latest`, and allows names the publish check (#2650) refuses. Its publish metadata (`worker-manifest.mdx:193,210`) leaves out `repo`, which the Registry's publishing guide puts in its example manifest (#2177).
- The configuration page says the console builds a form from an entry's schema (`configuration.mdx:82-84`); `ade`'s README says it does not.

### List `engine::metrics::list` with the other engine functions

Status: **pr** to iii-hq/iii (`engine/src/workers/engine_fn/mod.rs`, docs).

#2151 made the trace and log functions discoverable; `engine::metrics::list` is still missing from `DISCOVERABLE_ENGINE_FUNCTIONS` (`mod.rs:82-88`) and from every docs page.

### Docs that disagree with each other in iii-hq/workers

Status: **pr** to iii-hq/workers (docs), one pull request.

- The configuration SOP observes `on-updated` with `Capture::Output` (`docs/sops/configuration.md:357,367`); the engine puts `id` and `event_type` in the input, and the configuration page uses `capture: ["input"]`.
- `worker-readme.md:160` asks for "the `config.yaml` block"; the configuration SOP says integrated workers ship no `config.yaml`.
- `DOCUMENTATION_GUIDELINES.md:141` says agents read `SKILL.md` from the bundle; the publish script strips skills.
- The README says each worker ships a skill; the guidelines say "when present", and 46 of 94 have none.

## To iii-hq/templates

### Bump `@iii-dev/console-ui` to 0.5.0

Status: **filed** [iii-hq/templates#140](https://github.com/iii-hq/templates/pull/140), merged as `91e9411`.

iii's scaffolds `worker-node-ade`, `worker-crud` and `worker-python-ade` pin `@iii-dev/console-ui` 0.4.0, while the console serves 0.5.0's host APIs, so a worker started from them is typed against an older console than it runs in. The pull request moves all three to 0.5.0 and the smoke script's expectation with them; each template's typecheck and build pass on it. Nothing of ours waits on it: our workers are scaffolded from our own templates (`workers/greeter`, `workers/sample-service`), which pin 0.5.0 themselves, so there is nothing to switch back when it merges.

## To CLIProxyAPI

### Limit windows from the vendors' headers

Status: **issue** to router-for-me/CLIProxyAPI, before any pull request.

The proxy stores each vendor's rate-limit headers raw (`sdk/cliproxy/auth/types.go:370`) and reads them only for its own cooldowns, so anything that shows an account's weekly or five-hour window parses them again (`workers/gateway/src/limits.ts` here). Normalised windows (used, limit, resets at) on the management API would let that go. None of the earlier pull requests offered there has been merged, so this asks whether they want it first.

## To Effect

### `effect/ui`: render a view's subtree into another node

Status: **filed** [Effect-TS/effect#11868](https://github.com/Effect-TS/effect/issues/11868), closed as not planned.

ui-sdk's components take a `container` prop on a root popup, and every ui-sdk adapter renders the popup there (React's `renderPopup` portals it, `packages/react/src/popup.tsx`). Its Effect UI adapter, `@ui-sdk/effect` (vercel-labs/ui#1665; `packages/ui-sdk-effect` here builds it from `Saissaken/ui` `8c5370b7`), accepts the prop and does nothing with it, and skips the shared test for it, because Effect UI has no way to put a view's subtree under another node: the renderer computes each child's node range from its rendered tree and never inserts by index (`Renderer.ts`, the `Host` contract), so an adapter that moved a node itself would break the diff, and Effect UI's own kit renders its popups in place, in the top layer (`kit/Popover.ts`, `portal`). A popup rendered in place is right for most pages; one that must render into a given element cannot. Asked for: a view node that renders its children under a target node the host resolves, with events and the diff following it there, so the adapter can honour `container` and unskip the test. How it fits the renderer is Effect UI's design, so an issue first, with the adapter's skipped case as the example.

### `HttpEffect.toHandled` fails although its type says it cannot

Status: **pr** to Effect-TS/effect: the documentation and type say it re-raises; changing the behaviour is theirs.

`toHandled` is typed `Effect<void, never, …>` (`http/HttpEffect.ts:63`) and documented as converting failures into responses, yet after writing the response it returns `Effect.failCause(cause)` (`:71`) with the original typed failures and a defect added (`HttpServerError.ts:304-344`). Either the type and docs say it re-raises, or a variant answers and swallows. Removes the `catchCause` in `iii-effect-adapters/src/http-api.ts:104-125`. Related, not duplicates: #10364, #10513, #10976.

### Keep a description on a `Date`, `BigInt` or `Redacted` field's JSON Schema

Status: **pr** to Effect-TS/effect (`Schema.toJsonSchemaDocument`).

A `description` set with `annotate` on `Date`, `DateTimeUtc`, `DateTimeZoned`, `BigInt` or `Redacted` is dropped from the JSON Schema of its JSON codec; `annotateKey` keeps it, inside an `allOf` (effect 4.2.1, `iii-effect/tests/across-call-schema.test.ts`). Every function's `request_format` here is that document, and an agent reads the description to fill the field. Carrying a declaration's annotations onto its encoded form.

### Let a consumer that leaves a stream early end it as interrupted

Status: **pr** to Effect-TS/effect (`Stream.toAsyncIterable`).

`return()` on the iterator closes the stream's scope with `Exit.void` (effect 4.2.1, `Stream.ts`), so `Stream.onExit` and `Stream.ensuring` see a consumer that left early as a completed stream, and a producer cannot tell "read to the end" from "abandoned" (`iii-effect-adapters/tests/map-stream-backpressure.test.ts`). Closing with an interruption.

## To Effect's lint tools

### `processEnv`: a write is not a read

Status: **filed** [Effect-TS/tsgo#1195](https://github.com/Effect-TS/tsgo/pull/1195), merged as `99d3616`.

`processEnv` and `processEnvInEffect` in `@effect/tsgo` report every `process.env.X` access, writes included, although the message says "reads". A worker that keeps its payloads out of traces imports `iii-effect/private`, which sets `process.env.III_DISABLE_TRACE_PAYLOADS = "1"` (`packages/iii-effect/src/private.ts`), so it gets reported. The fix skips write targets and `delete` operands, in the Go rule and its Rust port. Once it ships, the rule can be turned on without a suppression on that line.

### Say which tsrs build `effect-tsgo tsrs` runs

Status: **filed** [Effect-TS/tsgo#1197](https://github.com/Effect-TS/tsgo/pull/1197), open.

When the installed `tsrs` (or `typescript` 7) has no packaged build, `effect-tsgo tsrs` and `tsc` quietly run the latest supported one: with `tsrs` 7.1.0-rc.3 installed, `@effect/tsgo` 0.76.2 runs rc.2. The README documents this, but nothing says so at run time. The change prints one line on stderr naming the version that runs and the supported ones, written straight to file descriptor 2 so piped output stays blocking for the tool.

### Effect diagnostics under `// @ts-expect-error`

Status: **withdrawn**. Already open upstream as a question to the maintainers, [Effect-TS/tsgo#1101](https://github.com/Effect-TS/tsgo/issues/1101): the compiler patches exempt Effect diagnostics from `@ts-expect-error` on purpose.

### Ultracite: Effect's diagnostics without patching Oxlint

Status: **filed** [haydenbleasel/ultracite#903](https://github.com/haydenbleasel/ultracite/pull/903), merged as `b1683c3`.

Ultracite's Effect section documents only the route that patches `oxlint` and `oxlint-tsgolint`, which is why it ships no Effect preset (#816). `effect-tsgo tsc --noEmit` with the `@effect/language-service` tsconfig plugin runs the same diagnostics in the type check, with stock Oxlint and nothing pinned.

## Ours, not upstream

### Settings

Status: **ours**. The Effect side of the configuration SOP's "Tier 1" (a cell swapped on every change), built from iii's configuration functions; it needs nothing more from iii.

### The rest of `iii-effect`

Status: **ours**. Sessions, views, the guard and the evlog wiring are opinionated layers over the SDK that belong with the workers using them; the core that could go to iii is [An Effect entry point for the Node SDK](#an-effect-entry-point-for-the-node-sdk).

### `web-sessions`: its own HTTP client

Status: **ours**. A call that carries a person's web session cannot go out through `web::fetch`: the session's cookies and the credentials derived from it would travel as another worker's input and into its traces; it takes no proxy per call, so an account's egress route could not apply; its headers object doesn't say how a repeated `Set-Cookie` arrives; and it truncates a body rather than refusing it. So `web-sessions` sends with Node's `fetch` and undici from inside itself, redirects not followed and bodies streamed up to a limit. It would move to `web::fetch` only if the session never left it, which a call to another worker can't give.

### The failure wire format

Status: **ours**. `src/wire.ts` works around the error-code entry above and shrinks when it lands.

### Sessions

Status: **ours**. A wide event for a unit wider than an invocation, kept in iii's state worker. evlog keeps a session roll-up for `eve` (#1134); a store-agnostic one could be offered to evlog once ours has held on real workers.

### Sessions delete by compare-and-set

Status: **ours**. [The session lane](../packages/iii-effect/src/session-lane.ts) still waits up to 90 seconds per check after an unanswered delete when the closing record remains. [The fault tests](../packages/iii-effect/tests/session-faults.test.ts) model a delete arriving 30 seconds late. Compare-and-set to `null` could avoid that wait but would leave a key in the listing. See [conditional delete](#state-a-delete-that-only-removes-what-its-writer-last-saw).

### Cleaned span failures

Status: **ours**. Recording an expected failure by tag and message and a defect without host paths (`src/tracer.ts`) is a choice about what this repository exports, not a defect in the tracer.

### Caller attribution

Status: **ours**, until "Let a call name its caller" lands; `tests/live.test.ts` holds both paths.

### The adapters

Status: **ours**. Effect services built on iii's workers; several work around gaps above, and they stay with the workers that use them until those settle.

### Effect metrics as SDK instruments

Status: **ours**, until the metrics entry lands.

### The workflow engine

Status: **ours**. It stands on workarounds for a durable write, a delayed message and Effect's internal workflow modules, and its guarantees should be proved on real workers first.

### Export what a third-party `WorkflowEngine` needs

Status: **ours**. `RetryingExecution` and `reuseOrForkScope` are internal to Effect (`WorkflowEngine.ts:30-31`); `iii-effect-workflow/src/runs.ts:27` redeclares the reference under the same key, which works. If it is ever raised, the defect-shaped form is that the public `makeUnsafe` should clear `RetryingExecution` itself.

### Publish Effect's backend test suites

Status: **ours**. A preference; the key-value suite is ported here (`iii-effect-adapters/tests/key-value-store.test.ts`).

### Export `RpcServer`'s middleware step

Status: **ours**. `applyMiddleware` is a ten-line loop over public API, and nothing here uses `RpcMiddleware`.

### An open reason on `RpcClientError`

Status: **ours**. A design preference; iii's codes travel in the defect's message.

### Expiry and set-if-absent on `KeyValueStore`

Status: **ours**. `BackingPersistenceStore.set` already takes a `ttl`, so a state-backed `BackingPersistence` can expire entries without a change to Effect.

### `network_idle` waits out the whole timeout on busy pages

Status: **ours**. Idle means no request for 500 ms, as in Playwright, which discourages it; the fixed wait of our own `reader` is the right answer.

### Search over what a secret is for

Status: **ours**. Searching a password manager's items belongs to the store worker's own functions, as the `secrets` store spec says.

### Documents and meetings

Status: **ours**. No layer is missing: `document` turns Office files into Markdown, and Meet's recordings go to our `media` and to `voice`. Photos are different: adding one to a person's library is one job many callers have, so it has a layer, `photos` (see [Layers for a person's own data](#layers-for-a-persons-own-data)); a photo's bytes still go to `media` and `storage`.

### mcp-server and our door

Status: **ours**. `mcp-server` 0.7.5 offers fixed `iii_*` tools and one text block per result, so it cannot carry a view; #45, opened in April 2026 and open, lists MCP Apps as deferred. Our [`mcp-apps`](../workers/mcp-apps) does what that leaves out. A mode of `mcp-server` that does the same from the `ui` metadata could be proposed if they take it up.

## Withdrawn

### `RpcSchema.getStreamSchemas` public

Status: **withdrawn**. The public `isStreamSchema` narrows to a type whose public `success` and `error` are what it returns.

### The carrier-grade NAT range in the SSRF blocklists

Status: **withdrawn**. Never true: `web` and `browser` block `100.64.0.0/10` (`web/src/ssrf.rs:61`, `browser/src/ssrf.rs:68`), at the commit first cited too. <!-- check-public: allow the carrier-grade NAT range as a whole, which names no machine -->

### `template/` reads as a worker template

Status: **withdrawn**. Its README now says it downloads templates for local development.

### A login per call in `slack` and `github`

Status: **withdrawn**. Covered by #2111 for Slack and by #2110 and "more than one account" for GitHub.

### A call gate for every caller

Status: **withdrawn**. Duplicate of [A gate before every call](#a-gate-before-every-call), and wrong where it differed: the gate does not hold calls.

### Sign in to `email` with OAuth (XOAUTH2)

Status: **withdrawn**. Duplicate of the `email` entry, filed as #2112.

### A store interface in `secrets`

Status: **withdrawn**. Duplicate of the `secrets` store entry.

### A remote browser as a configured engine

Status: **withdrawn**. Duplicate of "A remote browser behind every `browser::*` function".

### Keep a tool's `_meta` in `mcp-client`

Status: **withdrawn**. Duplicate of #2108, merged.

### A deny no mode lifts

Status: **withdrawn**. Part of #2116.

### Refuse names the registry's rule forbids

Status: **withdrawn**. `iii build --publish` refuses them since #2650; the manifest page that still allows them is in the docs entry.

## A gate before every call

**The need.** A person writes a rule ("nobody purges a mailbox", "anything that sends from this account waits for me"), and it has to hold for every call of that function, whoever makes it: an agent, another worker, a queued message, a `cron` tick, a web request, a program. Today it holds only for functions whose worker asks before running: `iii-effect`'s `guard()` does that for our workers, and a worker from the registry does not ask.

**The proposal.** One engine setting that names a gate function, which the engine calls before it routes any invocation, the way an `on-pre-call` hook works for the harness:

```yaml
call_gate:
  function_id: rules::decide # any worker may serve it
  worker: rules # the only worker that may serve it
  timeout_ms: 2000
  on_unavailable: deny # deny | allow; deny is the safe default
  exempt: [engine::*, configuration::*] # never gated; the gate's own worker is always exempt
```

- **Input.** What the engine knows and a worker cannot fake: the function id and namespace; the caller's worker as its connection registered, its function and invocation, and the parent chain; the observer and activation when the call is a delivery; the per-call metadata; and the payload, redacted by the engine's own rule.
- **Answer.** `continue`, or `deny` with a reason that reaches the caller as a refusal code. Holding stays with the layers that can wait (the harness turn, an inbox).
- **Every way in.** Direct calls, observer deliveries (`cron`, `queue`, `http` routes), queued calls when they are delivered, and calls a worker makes to its own functions; the engine already stops local dispatch under middleware (`observer/owner.rs:1754-1759`).
- **Failing closed.** While the gate's worker is not connected, `on_unavailable` decides; the gate's own calls are exempt, so it cannot loop.
- **Owner pinned.** The setting names the worker that may serve the gate.

**Why upstream.** Only the engine sees every call. With it, `guard()` in `iii-effect` becomes unnecessary, and a rule written once holds for registry workers as for ours. The existing doors (the harness's lists and hook, `rbac-proxy`, `middleware_function_id`) each cover some callers; the issue says which in general terms and leaves out the measured ways around them.

## Logs: filter by attribute, keep more than 1000

The issue for iii-hq/iii that groups what wide events need from the engine, as filed in [#2697](https://github.com/iii-hq/iii/issues/2697). Checked on engine 0.27.1 and on `main` at `ba3b5fe` (0.28.0-rc.4); nothing in it changed between them. Its smaller companions, filed on their own; none was filed by the time it went out, so each is linked from it in a comment once it is: [Default the OpenTelemetry service name to the worker name](#default-the-opentelemetry-service-name-to-the-worker-name), [Tell a worker when its connection comes back](#tell-a-worker-when-its-connection-comes-back), [Tie a configuration change to its notice](#tie-a-configuration-change-to-its-notice), [Telemetry per connection, not per process](#telemetry-per-connection-not-per-process).

> ### `engine::logs::list`: filter by attribute, say what was evicted, and keep logs as long as traces
>
> ## What
>
> `engine::logs::list` can't find a log record by what it holds, can't say what it no longer holds, and keeps records for minutes rather than as long as their traces. Four changes, most useful first:
>
> 1. **Attribute filters on `engine::logs::list`**, like `engine::traces::list` has (`attributes`, `exclude_attributes`, `service_name`). If it took iii's filter language instead, with the record bound as `input` the way an `observability::on-log` observer's filter already sees it, it would also cover ranges and prefixes.
> 2. **A response that says what is missing**: the timestamp of the oldest record still held, or a count of evicted records, so a full window can be told apart from a complete answer.
> 3. **A cursor**: a sequence number on each record and `after: <sequence>`.
> 4. **A log store on disk** next to `trace_storage`, with its own retention and size cap. If that's out of scope, 1 to 3 would make it practical for a worker to be that store.
>
> ## Why
>
> Some workers emit one structured record per invocation: the whole event as JSON in the body, its key fields as attributes, the invocation's trace and span ids on the record. The point is to go from something a person knows (an order number, an account, a failed function) to that record, and from its trace id to the trace. Today that breaks in three places.
>
> **No filter by content.** `engine::logs::list` filters by `trace_id`, `span_id`, `severity_min`, `severity_text`, `start_time` and `end_time` ([`LogsListInput`](https://github.com/iii-hq/iii/blob/ba3b5fe8b3c0b19e8be9b61b9dac67195d60b069/engine/src/workers/observability/mod.rs#L446-L463)). It can't filter by attribute, by `service_name` or by body. `engine::traces::list` takes `attributes`, `exclude_attributes` and `service_name` (a case-insensitive substring); logs have no counterpart.
>
> **The window is short and doesn't say so.** The log store is an in-memory queue of `logs_max_count` records (default 1000) kept for `logs_retention_seconds` (default 3600) ([config](https://github.com/iii-hq/iii/blob/ba3b5fe8b3c0b19e8be9b61b9dac67195d60b069/engine/src/workers/observability/config.rs#L479-L480)), and the engine's own `tracing` lines share it. On 0.27.1 with a few workers, 1000 records covered 38 minutes when quiet (565 of them engine lines), 4 minutes after some test calls, and 3 seconds at 300 records a second. `total` counts the matching records still held, so a list that lost most of its window looks complete. Traces are kept on disk, by default for 30 days (up to 1 GiB); their log records are gone within the hour, and at once on a restart.
>
> Raising `logs_max_count` keeps more in memory, and a stricter `level` keeps engine lines out, but neither gives a way to query by content. `logs_exporter: otlp` hands records to a collector, which is fine for anyone who runs one, but the exporter reads the same 1024-record broadcast and drops on lag ([`otel.rs`](https://github.com/iii-hq/iii/blob/ba3b5fe8b3c0b19e8be9b61b9dac67195d60b069/engine/src/workers/observability/otel.rs#L5824-L5828)), so the exported stream has gaps under load too.
>
> **No cursor.** A reader that wants "everything since I last looked" pages by `offset` over a store that shifts under it, or by overlapping time windows it has to deduplicate.
>
> ## Notes
>
> Checked on 0.27.1 and on `main` at `ba3b5fe` (0.28.0-rc.4); none of the above changed between them.
>
> Two smaller things in the same area:
>
> - The engine's single `observability::on-log` subscriber reads the same 1024-record broadcast. When it lags, every observer misses those records; the only sign is a warning at most every 10 s (since #2346), and the skipped records aren't in any observer's `dropped` counts.
> - The request schema of `observability::on-log` marks `trace_id`, `span_id` and the instrumentation scope's name and version as required strings ([`LogEvent`](https://github.com/iii-hq/iii/blob/ba3b5fe8b3c0b19e8be9b61b9dac67195d60b069/engine/src/event_formats.rs#L88-L114)), but the engine sends `null` for them on records without a trace or scope.
>
> What a worker can do meanwhile: observe `observability::on-log` with a filter on a marker attribute, store each record in SQLite with an index over every field, and read `engine::logs::list` after a start or a reconnect to catch up, deduplicating by body. It still loses whatever the store no longer holds by then: at 300 records a second, a 5-second restart of that worker lost about 500 of 1500.
>
> Related: #1859 made `logs_max_count` and the exporter runtime-tunable; #2072 reported the lag-warning loop, fixed by #2346; #2365 fixed the on-log loop. Happy to split this into separate issues if that's easier to track.

## mcp-client: keep MCP Apps views and typed results

What #2108 changed, additively; every existing function id and field stays. `mcp-client` 0.2.2 dropped what MCP Apps needs: a tool's `_meta`, the `io.modelcontextprotocol/ui` extension at `initialize`, `structuredContent` beside `content`, `outputSchema`, and `ui://` resources whole (Excalidraw's view is about 450 KB, past the 120 KiB cut).

- The client announces `extensions: {"io.modelcontextprotocol/ui": {"mimeTypes": ["text/html;profile=mcp-app"]}}`.
- A tool's `_meta.ui` becomes function metadata `ui`, and a tool with a `ui://` view gets `ui_read` naming the function that hands it out: the keys `iii-effect` uses for workers' own views.
- For a server with a view, `mcp::<server>::ui::read` reads a `ui://` resource whole, up to 5 MiB, refusing anything but `text/html;profile=mcp-app`.
- A tool with a view or an `outputSchema` keeps `structuredContent`, and one with an `outputSchema` gets a `response_format` from it.

Proved with `cargo test` and against Excalidraw's public MCP server, whose view [`mcp-apps`](../workers/mcp-apps) served to the MCP Apps reference host.
