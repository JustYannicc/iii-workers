# Effect on iii

What each part of Effect 4 becomes on an iii engine, how we know, and what is still to decide. Every worker in this repository is written in Effect; the aim is that a worker author reaches for any Effect module and it lands on the engine: durable where Effect says durable, scheduled by the engine, stored in the engine, visible in the engine.

Checked against Effect 4.2.0 and iii 0.27.1. Four things are in here:

- [What works today](#what-works-today), in one screen.
- [The matrix](#the-matrix): one row per Effect capability, with its status and the evidence.
- [What iii guarantees underneath](#what-iii-guarantees-underneath), measured, because every "durable" rests on it, then [what happens when an answer is lost](#when-an-answer-is-lost) and [why there is one copy of everything](#one-copy-of-everything).
- [The design questions](#the-design-questions), each with a recommendation and the decision that stays with the maintainer.

Proposals to iii and to Effect are in [upstream.md](upstream.md).

## What works today

**With nothing added.** Everything in Effect that runs inside one process: `Effect`, `Layer`, `Scope`, `Schema`, `Stream`, `Queue`, `PubSub`, `Schedule` and `Effect.retry` inside one invocation, `Cache`, `Semaphore`, STM, `HttpClient` through `FetchHttpClient`, `TestClock`. `FileSystem`, processes, sockets and a port of the worker's own run on its machine too, once a platform layer such as `@effect/platform-node` is installed; no package here installs one. Through `iii-effect`: typed functions, calls with typed failures, observers, settings, one wide event per invocation, and Effect spans and logs in the engine's traces and logs.

**With an adapter in this repository,** each run against a real engine:

| You reach for | Import | It is backed by |
| --- | --- | --- |
| `Workflow`, `Activity`, `DurableClock`, `DurableDeferred` | `iii-effect-workflow` | `state` for the journal, `cron` for the sweep |
| An automation: records moving through declared stages, a person, retries, a hold, sets (no Effect module; Effect's `Workflow` is the other way to write one) | `iii-effect-flow` | `iii-effect-workflow`'s state journal, `cron` for the net |
| `KeyValueStore`, and on it `Persistence` and `PersistedCache` | `iii-effect-adapters/key-value-store` | `state` |
| `RateLimiter` shared between workers | `iii-effect-adapters/rate-limiter-store` | `state` |
| A lock across workers | `iii-effect-adapters/lock` | `state` |
| A job on a `Cron` | `iii-effect-adapters/schedule` | `cron` |
| A durable work queue | `iii-effect-adapters/queue` | `queue` |
| A `Stream` in a call's payload or result | `iii-effect-adapters/stream` | the engine's streams |
| `Metric` | `iii-effect-adapters/metrics` | the engine's metric store |
| `SqlClient`, and on it `SqlModel`, `Migrator`, SQL-backed `Persistence` and `PersistedQueue` | `iii-effect-adapters/sql-client` | `database` |
| `Config` reading a worker's settings; a secret as a `Redacted` | `iii-effect-adapters/config`, `/secrets` | `configuration`, `secrets` |
| `effect/ai` tools from iii functions | `iii-effect-adapters/tools` | any function on the engine |
| `HttpApi` and `HttpRouter` behind the engine's HTTP port | `iii-effect-adapters/http-api` | `http` |

**Designed, not built:** a model provider for `effect/ai` (the engine has no model access yet), an `HttpClient` that leaves through the engine, a SQL journal for workflows, pub/sub across workers, `PersistedQueue` and `CircuitBreaker` stores on `state`.

**Does not fit:** `effect/cluster`'s sharding and runners (iii gives a function one host, so there is nothing to shard across), websockets through the `http` worker, `FileSystem` over object storage, a `Schedule` that resumes after a restart (use a cron job or a workflow).

**Proven only on a scratch engine, not on the engine the workers run on (same version):** `sql-client` (no `database` worker there), `queue`, `config` and the workflow flush (each leaves something iii cannot delete), `http-api` (its HTTP port is not reachable from outside its machine), and everything that needed the engine killed or restarted.

## The matrix

Each table is one area. A row is an Effect API a worker author reaches for, what it becomes on iii, the iii worker and functions behind it, the code that connects the two, how far that code has come, and how we know.

- **works as is**: Effect's own code runs on iii with nothing added.
- **adapter built**: the code that connects it is in this repository.
- **designed**: a design exists, sometimes with a prototype that ran, but no code is in the repository.
- **does not fit**: iii has nothing for it to stand on, or already does it another way. The cell before the status says why.
- Evidence marks: `engine` ran on a real iii 0.27.1 engine, `test` ran in a test with no engine, `source` was read in Effect's or iii's source, `assumed` was not checked.
- After the marks comes where to look. `live/…` and `tests/…` are under `packages/iii-effect-adapters/` unless the path starts with `iii-effect/` or `iii-effect-workflow/`. "Effect's `X.ts`" is a module of the installed `effect` 4.2.0. "survey" means it ran while this matrix was made, but the script is not in the repository.
- "against a stand-in" means a worker with the same request and response took the place of an iii function that could not be called. "scripted model" means the tool calls were real and the model was not.
- An adapter named `iii-effect-adapters/queue` lives in `packages/iii-effect-adapters/src/queue.ts`.
- What `state`, `queue`, `cron` and a call guarantee under every row is in [What iii guarantees underneath](#what-iii-guarantees-underneath).

### Functions and calls

| Effect capability | On iii it means | Backed by | Adapter | Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| A function as a contract: `defineFunction`, `implement`, `serve` | One iii function per contract, registered with its input and output schemas as `request_format` and `response_format` (`engine::functions::info` returns them as `request_schema` and `response_schema`). | the engine's function registry, `engine::functions::info` | none: `iii-effect` itself | **works as is** | engine: `live/tools.ts`, `live/stream.ts` (functions served from contracts and called through the engine) |
| `call` with a contract | One call through the engine. A declared failure arrives as its own class, and iii's codes (`TIMEOUT`, `function_not_found`) and `iii-effect`'s own (`invalid_input` when the callee refuses the payload) arrive as `CallFailed{code}`. | the engine's call routing | none: `iii-effect` itself | **works as is** | engine: `live/tools.ts` (a declared failure, and a `CallFailed`), test: `tests/sql-client.test.ts` (`TIMEOUT`) |
| `observe(source, target)` | The target runs whenever the source runs, as an engine observer with an optional stable id. | engine observers, `engine::observers::list` | none: `iii-effect` itself | **works as is** | engine: survey, `live/http-api.ts` |
| `Schema` as the wire format (`Schema.toCodecJson`, `Schema.toJsonSchemaDocument`) | Payloads are JSON written by each schema's JSON codec. `Schema.Number` advertises `NaN` and `Infinity` as strings, so `defineFunction` throws at start-up on it and contracts use `Schema.Finite` or `Schema.Int`. | the engine's function registry | none: `iii-effect` itself | **works as is** | engine: survey. test: `iii-effect/tests/contract.test.ts` (the refusal) |
| Stopping a worker (`runMain` closing `serve`) | Running invocations get `shutdownGrace` to finish before the worker leaves, so a stop mid-work is not a failed call. | the engine's worker connection | none: `iii-effect` itself | **works as is** | engine: survey. test: `iii-effect/tests/shutdown.test.ts` |
| Fibers a handler forks (`Effect.forkChild`, `forkScoped`, `forkDetach`, `FiberSet`) | Each invocation runs in its own scope, so a `forkChild` or `forkScoped` fiber ends with it. A `forkDetach` fiber, or one run in a layer's `FiberSet`, outlives it: its spans stay in the caller's trace, its logs are dropped, and the shutdown drain does not wait for it. | nothing: in-process | none | **works as is** | source: `iii-effect/src/serve.ts`, Effect's `Effect.ts`. engine: survey (logs of a workflow run after its invocation ended) |
| `Rpc.make`, `RpcGroup`, `RpcClient`, an `Rpc` with `stream: true` | Each `Rpc` would be its own iii function, served through `serve` and called through `call`, with a streaming result as an iii stream. A prototype ran this way on an engine; contracts stay the way to write a function, so it is not in this repository. | `serve` and `call` from `iii-effect` | none | **designed** | engine, test: survey |
| `RpcMiddleware`, `RpcTest.makeClient` | In-process, with no engine involved. In the prototype, server middleware ran inside the invocation after the payload was decoded; request headers do not cross iii, so middleware that reads them sees none. | nothing: in-process | none | **works as is** | test: survey |
| A contract as an `Rpc` (`toRpc`, `fromRpc`) | One definition feeding the Effect modules that take an `Rpc`. About 130 lines in the prototype; it needs `defineFunction` to keep its id as a literal type. A contract as an `effect/ai` tool is built: see AI. | nothing: in-process | none | **designed** | test: survey |
| `discard: true` on an `RpcClient` request | Fire-and-forget would map to iii's void call. Today `discard` runs as a full call. | the engine's call routing | none | **designed** | source: survey |
| A multiplexed `RpcServer.Protocol`, a binary `RpcSerialization` | One function carrying every message loses per-function schemas, observers, permissions and callers that are not Effect, and iii payloads are JSON. | one function per worker | none | **does not fit** | engine, source, assumed: survey |
| `RequestResolver` batching (`makeGrouped`, `batchN`) | The engine has no batch call, so batching pays only when the callee offers a many-form such as `database::executeBatch`. | the callee's many-form | `RequestResolver.make` over a `call` | **designed** | engine: survey |

- Interrupting a caller does not stop the callee. iii has no cancel message for a call.
- A call in flight when the engine dies hangs until the caller's timeout. See [What iii guarantees underneath](#what-iii-guarantees-underneath).
- `effect/rpc` is marked unstable in Effect 4.2.0, as is every module of the other subpaths in this matrix (`effect/workflow`, `effect/persistence`, `effect/sql`, `effect/http`, `effect/ai`, `effect/cluster`).

### Workflows

Automations are better written as flows (`iii-effect-flow`): records in declared stages rather than code replayed from the top, so a fix reaches a waiting record and rules across records are part of the declaration. Its README says how the two relate. The rows below are Effect's own workflow module.

| Effect capability | On iii it means | Backed by | Adapter | Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| `WorkflowEngine` | Each execution is one `state` scope holding its payload, step results, deferred results and result; a small second scope lists what needs attention. A sweep, on a cron tick or at a clock's deadline, fires due clocks and replays the runs a dead process left. | `state::get`, `state::compare-and-set`, `state::delete`, `state::list`, with flush `state::claim-namespace` and `<worker>::state::compare-and-set` (`durable: true`), `cron::on-tick` observed by `<worker>::workflow::sweep` | `iii-effect-workflow` `layer({ worker })`; `layer({ journal })` takes another store with five operations | **adapter built** | engine, test: `iii-effect-workflow/live/order.ts`, `iii-effect-workflow/tests/recovery.test.ts`, `iii-effect-workflow/tests/journal.test.ts` |
| `Workflow.make`, `execute`, `poll`, `toLayer` | A workflow starts from an ordinary function the author writes, and the same payload joins the same execution. | as `WorkflowEngine` | `iii-effect-workflow` | **adapter built** | engine, test: `iii-effect-workflow/live/order.ts`, `iii-effect-workflow/tests/engine.test.ts` |
| `Activity.make` | A step whose result is recorded once under its name and attempt. A replay returns that result without running the step. | `state::get`, `state::compare-and-set` | `iii-effect-workflow` | **adapter built** | engine: `iii-effect-workflow/live/order.ts` |
| `Activity.retry`, `Activity.CurrentAttempt` | Each attempt is its own record, and a retry with a schedule waits with `DurableClock.sleep`. | as `Activity.make` | `iii-effect-workflow` | **adapter built** | source, test: survey (on Effect's memory engine only) |
| `Activity.idempotencyKey` | A stable key per execution and step, for the outside system to drop a repeated side effect. | nothing: in-process | none | **works as is** | source: survey |
| `DurableClock.sleep` | A deadline record plus a timer in the worker that calls the sweep at the deadline. After a restart the sweep fires it, late by the downtime plus at most one sweep interval. Every sleep is durable: `DurableClock.InMemoryThreshold` is zero, not Effect's 60 seconds. | `state::compare-and-set`, `state::list`, `<worker>::workflow::sweep`, `cron::on-tick` | `iii-effect-workflow` | **adapter built** | engine, test: `iii-effect-workflow/live/order.ts`, `iii-effect-workflow/tests/recovery.test.ts`, `iii-effect-workflow/tests/clocks.test.ts` |
| `DurableDeferred.make`, `await`, `token`, `succeed`, `done` | A named wait that a plain function call completes with its token. The first completion wins. | `state::compare-and-set` | `iii-effect-workflow` | **adapter built** | engine, test: `iii-effect-workflow/live/order.ts`, `iii-effect-workflow/tests/engine.test.ts` |
| `DurableDeferred.raceAll`, `Activity.raceAll`, `DurableDeferred.into` | The winner is recorded like any deferred result, so an approval can race a timeout. | `state::compare-and-set` | `iii-effect-workflow` | **adapter built** | source: survey |
| A workflow's `interrupt`, `Workflow.withCompensation`, `Workflow.addFinalizer` | Compensations register again on every replay and run when the run is interrupted or fails for good. | as `WorkflowEngine` | `iii-effect-workflow` | **adapter built** | test: `iii-effect-workflow/tests/engine.test.ts` |
| A child workflow (`execute` inside a workflow) | The parent is recorded with the child and woken when the child completes. | `state::compare-and-set`, `state::list` | `iii-effect-workflow` | **adapter built** | test: `iii-effect-workflow/tests/engine.test.ts` |
| `Workflow.SuspendOnFailure`, a workflow's `resume` | A failed run parks until someone calls `resume`, and the sweep leaves it alone. `resume` also clears a run the sweep marked stuck. | as `WorkflowEngine` | `iii-effect-workflow` | **adapter built** | test: `iii-effect-workflow/tests/stuck.test.ts` (`resume` of a stuck run). `SuspendOnFailure` itself: assumed |
| `DurableQueue.make`, `process`, `worker` | Work handed to a persisted queue whose consumer completes the workflow's deferred. It needs a `PersistedQueueFactory`; `PersistedQueue.layerStoreSql` over the `SqlClient` adapter would give one, and nobody has run it with a workflow. | `database`, or `state` through a store not built | none | **designed** | source: survey, Effect's `DurableQueue.ts` |
| `WorkflowProxy.toRpcGroup`, `toHttpApiGroup`, `WorkflowProxyServer` | Execute, discard and resume operations for each workflow, as an `RpcGroup` or an `HttpApi` group. Served with a prefix such as `shop::`, each would become an iii function. Not run. | the engine's function registry, `http` | `iii-effect-adapters/http-api` `serveHttpApi` for the HTTP group; nothing for the `RpcGroup` form | **designed** | source: Effect's `WorkflowProxy.ts`. assumed |
| Changing a workflow's code while executions wait | Neither Effect nor iii keeps a version. A replay runs whatever is registered under the workflow's name today, matched to the record by step name, and Effect warns that a changed `Activity.retry` policy can stop a replay early or repeat waits. | nothing | none | **does not fit** | source: Effect's `Workflow.ts`, `Activity.ts` (`retry`) |
| `DurableRateLimiter` | Not in Effect 4. Call the `RateLimiter` service's `consume` inside an activity, or wait with `DurableClock.sleep`. | nothing | none | **does not fit** | source: survey |

- A step's result is recorded once, and its code runs at least once. In the live run the step killed midway ran twice and the step that had finished ran once. Make side effects idempotent with `Activity.idempotencyKey`.
- While the worker lives, a sleep ends when its timer calls the sweep at the deadline. After a `kill -9` it fired 1.9 to 2.9 s after its deadline (six runs), and across an engine restart the next step finished 4.8 to 10.7 s after it (six runs; the engine was down until 2 s past the deadline). The cron sweep runs every 10 seconds by default.
- The journal is `state`, which saves a write up to 5 seconds after confirming it. A lost deferred completion would be the bad case: the caller was told it was done and the workflow never hears. `flush` is on by default and closes that window: on an engine, a completion survived a kill of the state worker with flush and was lost without it. It claims a private state namespace for good, saves every changed scope on each write, and still does not fsync.
- A run belongs to the process that provides the layer, and two workers with different names keep separate journals. Activities are spans inside the run's invocation, not invocations of their own.
- History is never deleted in this version. A `state` outage shorter than about a minute is retried, and a longer one stops the run without a result for a later sweep to finish. After 10 such runs in a row the execution is marked stuck and sweeps skip it until `resume`.

### Scheduling, queues and streams

| Effect capability | On iii it means | Backed by | Adapter | Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| `Schedule` inside one invocation: `Effect.retry`, `Effect.repeat`, `Schedule.exponential`, `Schedule.spaced` | An in-memory policy that dies with the invocation, so the caller sees the failure. | nothing: in-process | none | **works as is** | source: survey |
| `Cron`, `Schedule.cron` run by the engine | A served function observing `cron::on-tick`. Each fire is an invocation with its own wide event, and a call with `{}` runs it now. | `cron::on-tick`, `engine::observers::list`, `state::compare-and-set` (with `claim`) | `iii-effect-adapters/schedule` `schedule({ id, cron, description }, run)` | **adapter built** | engine, test: `live/schedule.ts`, `tests/schedule.test.ts` |
| A `Cron` with a time zone | iii's cron is UTC only, so the job observes a wider UTC expression and skips the ticks Effect's own `Cron` would not fire. | `cron::on-tick` | `iii-effect-adapters/schedule` | **adapter built** | test: `tests/schedule.test.ts`. engine: `live/schedule.ts` (the wider expression is accepted, no zoned fire observed) |
| `Schedule.spaced`, `Schedule.fixed` as repetition | An interval that divides a minute, an hour or a day becomes a cron expression. 90 s or 7 h is refused with the reason. | `cron::on-tick` | `iii-effect-adapters/schedule` `cronForInterval(duration)` | **adapter built** | test: `tests/schedule.test.ts` |
| A `Schedule` that resumes after a restart | Resuming one needs its saved state and a timer the engine does not have, and those two together are a workflow engine. | nothing | none | **does not fit** | source, test: survey |
| `Effect.sleep`, `Clock` across a restart | Process memory. The engine has no timer function, so a wait that must survive is a `DurableClock.sleep`. | nothing: in-process | none | **does not fit** | engine, source: survey |
| A one-shot timer outside a workflow | A deadline record in `state`, flushed before it answers, and a sweep every second that calls the target. | `state::compare-and-set`, `<worker>::state::compare-and-set` with `durable: true`, `cron::on-tick` | a timer worker | **designed** | engine: survey |
| A durable work `Queue` across workers | iii's named function queue: a message is stored before `enqueue` returns, held while no consumer runs, retried with backoff, then dead-lettered. | `queue::define`, `engine::queue::enqueue`, `engine::queue::dlq_messages`, `iii::queue::redrive`, `iii::queue::discard_message` | `iii-effect-adapters/queue` `defineQueue({ name, id, payload, config })` | **adapter built** | engine, test: `live/queue.ts`, `tests/queue.test.ts` |
| `PubSub` across workers, at most once | An event function the source calls and subscribers observe. A failed delivery is not retried. | `observe` on the event's function id | `defineEvent({ id, payload })` | **designed** | engine: survey |
| `PubSub` across workers, durable | A topic with one queue per subscriber, retried while the subscriber is there. | `iii::durable::publish`, `queue::on-message` | a topic form of `defineQueue` | **designed** | engine: survey |
| `Stream` across the engine | An iii stream in a payload or a result, one JSON value per line, pulled as the reader reads. | the engine's stream channels, through the SDK | `iii-effect-adapters/stream` `IIIStream`, `toIIIStream`, `fromIIIStream` | **adapter built** | engine, test: `live/stream.ts`, `tests/stream.test.ts` |

- A job misses every tick that falls while the engine or its worker is down, unless it sets `missed: { run: "once", scope }`: then it runs once for the latest missed fire when the worker starts, or within a minute if the worker stayed up. A zoned daily job runs two invocations a day, one of them skipped. In zones whose daylight-saving gap is not on the hour, or on a skipped calendar day, the job can differ from Effect's own `Cron` by one fire (5 of 3,200 random crons over a year).
- Queue delivery is at least once, so handlers must be idempotent. A dead-letter entry keeps the payload but not the error. A queue definition is global, replaced whole by every `define`, must exist before the first `enqueue`, and no queue function deletes it.
- A topic subscriber that is away for more than about 30 seconds stops receiving what is published after that, and a restart under a new observer id loses what it held. That is why durable pub/sub stays designed.
- A stream's handler invocation ends before the stream is read, so its progress is not on the wide event. A writer's typed failure reaches the reader as `StreamFailed{STREAM_ABORTED}`, and a reader that stops early stops the writer only once the buffers fill (after 145 values of 16 KiB in the live run).
- `Stream.fromQueue` fed by a queue consumer acknowledges each message once it is in memory, so a crash loses whatever was buffered.

### Storage and persistence

| Effect capability | On iii it means | Backed by | Adapter | Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| `KeyValueStore` (every method), `toSchemaStore`, `prefix` | One store is one `state` scope that every worker can read. `modify` is atomic per key through compare-and-set. | `state::get`, `state::set`, `state::delete`, `state::list_keys`, `state::compare-and-set` | `iii-effect-adapters/key-value-store` `layer({ scope })` | **adapter built** | engine, test: `live/key-value-store.ts`, `tests/key-value-store.test.ts` |
| `Persistence` (`layerKvs`, `layerBackingKvs`) with `timeToLive` | Entries are JSON strings under `storeId:` in the scope. Expiry is checked by the reader, which deletes the entry then. | as `KeyValueStore` | none beyond the `KeyValueStore` adapter | **works as is** | engine: `live/key-value-store.ts`, survey (expiry) |
| `PersistedCache.make` | An in-memory cache in front of `Persistence`, shared across processes and restarts. | as `KeyValueStore` | none beyond the `KeyValueStore` adapter | **works as is** | engine: `live/key-value-store.ts` |
| `Persistence.layerRedis`, `Redis` | iii offers no Redis protocol, Lua or pub/sub, and `state` covers the key-value part. | nothing | none | **does not fit** | source: survey |
| `RateLimiter` with `RateLimiterStore` (fixed window, token bucket) | Counters shared by every worker, one key per limiter key, changed by compare-and-set. | `state::get`, `state::compare-and-set` | `iii-effect-adapters/rate-limiter-store` `layer({ scope })` | **adapter built** | engine, test: `live/rate-limiter-store.ts`, `tests/rate-limiter-store.test.ts` |
| Adaptive limiting (`adaptiveConsume`, `adaptiveFeedback`), used by `HttpClient.withRateLimiter` | The same compare-and-set loop around Effect's own state machine. Today it fails with `RateLimitStoreError`. | `state::get`, `state::compare-and-set` | `iii-effect-adapters/rate-limiter-store` | **designed** | test: `tests/rate-limiter-store.test.ts` (the failure) |
| `Semaphore`, `PartitionedSemaphore` across workers | A claim `{ holder, until }` taken by compare-and-set and released only by its holder. Inside one function an in-memory `Semaphore` is enough, because the engine gives a function one host. | `state::compare-and-set` | `iii-effect-adapters/lock` `withLock(key, { scope, lease, timeout })` | **adapter built** | engine, test: `live/lock.ts`, `tests/lock.test.ts` |
| `PersistedQueue` (`offer` with `id`, `delay`, `deduplicate`, then `take`) on `state` | One record per element, claimed by compare-and-set with a renewed lock and settled when the take's scope closes. | `state::list`, `state::get`, `state::compare-and-set`, `state::delete` | a `PersistedQueueStore` layer | **designed** | engine: survey |
| `PersistedQueue` on iii's `queue` worker | The queue pushes to a function and has no pull, no delay and no de-duplication. Use `defineQueue`, or `PersistedQueue.layerStoreSql`. | `iii::durable::publish`, `queue::on-message` | none | **does not fit** | engine, source: survey |
| `CircuitBreaker` with a shared `CircuitBreakerStore` | Breaker state per key with a generation and a probe lease, each step one compare-and-set. | `state::get`, `state::compare-and-set` | a `CircuitBreakerStore` layer | **designed** | source: survey |
| `Cache`, `ScopedCache`, `Effect.cachedWithTTL`, `RcMap` | Per process. A cache shared by workers goes through `PersistedCache`, since `state` has no expiry. | nothing: in-process | none | **works as is** | source: survey |
| STM (`TxRef`, `TxQueue`, `TxHashMap`) across workers | `state` has one atomic step on one key and no transaction across keys. | `state::compare-and-set`, `state::update` | none | **does not fit** | engine: survey |
| `FileSystem` over the engine's object storage | `storage` is an object store (bucket and key, base64 bodies up to 10 MiB, presigned URLs), so a worker calls `storage::*` through contracts. | `storage::putObject`, `storage::getObject`, `storage::listObjects` | none | **does not fit** | engine: survey |

- Everything here inherits the `state` worker's write window: an acknowledged write can be lost if the state worker dies within about 5 seconds.
- `state` has no expiry. Limiter records, lock keys and `Persistence` entries that nobody reads again stay forever.
- `clear`, `clearPrefix`, `size` and `keys` list the scope and delete key by key: one call per key, not atomic.
- A lock is only its lease, with no renewal and no fencing token. A holder that runs past its lease loses the lock without knowing, waiters poll every 50 ms, and it is not fair.
- Under contention each consume or `modify` repeats its compare-and-set: about 11 per consume for 50 consumers on one key on an engine. That is fine for tens of callers per key, not hundreds. `HttpClient.withRateLimiter` needs `disableAdaptiveLearning: true` on this store.

### SQL

| Effect capability | On iii it means | Backed by | Adapter | Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| `SqlClient` (template tag, `sql.insert`, `sql.in`, `.values`, `.raw`, `.unprepared`) and `SqlError` | Each statement is one call to the engine's `database` worker, and the worker's errors become Effect's reasons (`UniqueViolation`, `LockTimeoutError`). | `database::query`, `database::execute` | `iii-effect-adapters/sql-client` `layer({ connection, maxRows, statementTimeout, transactionTimeout, nested })` | **adapter built** | engine, test: `live/sql-client.ts`, `tests/sql-client.test.ts` |
| `withTransaction`, `afterCommit` | One worker transaction (`BEGIN IMMEDIATE`), committed on success and rolled back on failure or interruption. | `database::beginTransaction`, `database::transactionQuery`, `database::transactionExecute`, `database::commitTransaction`, `database::rollbackTransaction` | `iii-effect-adapters/sql-client` | **adapter built** | engine, test: `live/sql-client.ts`, `tests/sql-client.test.ts`, survey (`afterCommit`) |
| A nested `withTransaction` | The worker refuses `SAVEPOINT`, so `nested: "fail"` refuses an inner transaction and `nested: "join"` runs it inside the outer one, all or nothing. | as `withTransaction` | `iii-effect-adapters/sql-client` | **adapter built** | test: `tests/sql-client.test.ts`. engine: survey |
| `statement.stream`, `SqlStream` | No cursor: the whole result arrives in one message, then streams from memory. | `database::query` | `iii-effect-adapters/sql-client` | **adapter built** | engine: survey |
| `SqlSchema`, `SqlModel.makeRepository`, `Migrator` with `Migrator.fromRecord` | Typed rows from the worker, and migrations each run once in one worker transaction. | as `SqlClient` | none beyond the `SqlClient` adapter | **works as is** | engine, test: `live/sql-client.ts`, `tests/sql-client.test.ts` |
| `PersistedQueue.layerStoreSql` | A durable queue in the engine's database, polled every second by default. | as `SqlClient` | none beyond the `SqlClient` adapter | **works as is** | engine, test: `live/sql-client.ts`, `tests/sql-client.test.ts` |
| `Persistence.layerBackingSql`, `Persistence.layerSql` | Effect's persistence in a table of the engine's database. | as `SqlClient` | none beyond the `SqlClient` adapter | **works as is** | test: `tests/sql-client.test.ts`. engine: survey |
| `SqlEventJournal.layer` | `EventLog`'s journal rows in the engine's database, with `BLOB` cells decoded to bytes by the adapter. | as `SqlClient` | none beyond the `SqlClient` adapter | **works as is** | engine: survey. test: `tests/sql-client.test.ts` (`BLOB` cells) |
| `EventLogRemote`, `EventLogServer` sync | Sync between replicas runs over an RPC socket, which iii does not carry today. | nothing | none | **designed** | source: survey |
| `Reactivity`, `sql.reactive` | Cached queries run again when `database::on-row-changed` reports a committed write to their table. | `database::on-row-changed` | a function observing `database::on-row-changed` that calls `Reactivity.invalidate` | **designed** | engine: survey |
| Postgres or MySQL through the `database` worker | The worker speaks both, and the client needs each dialect's compiler and error codes. | `database::listDatabases`, `database::query`, `database::execute` | `iii-effect-adapters/sql-client` | **designed** | source: survey |
| `@effect/sql-pg`, `@effect/sql-sqlite-node` used directly | An ordinary Node client whose data lives outside the engine. It is the choice for savepoints, cursors, `LISTEN` or a database the engine cannot reach. Neither package is installed here. | nothing: in-process | none | **works as is** | assumed |

- The client is SQLite only, and every writer on one database shares SQLite's write lock. A writer that waits longer than about 5 seconds fails with `LockTimeoutError`.
- A timeout does not stop a statement in the worker. One runaway query held the write lock for about 10 minutes.
- No cursor and no paging: one million rows arrived as one 50 MB message in 1.28 s.
- Integers above 2^53 lose precision on read.
- A worker that dies mid-transaction leaves it holding the write lock until its deadline (30 s by default, 5 minutes at most). `reserve` is not one session: only a transaction keeps one connection.

### Settings and secrets

| Effect capability | On iii it means | Backed by | Adapter | Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| A worker's own settings (`defineSettings`) | One configuration entry with a schema, checked when saved, read with `settings.get`, with changes as `settings.changes`. | `configuration::ensure`, `configuration::get`, `configuration::on-updated` | none: `iii-effect` itself | **works as is** | engine: `live/config.ts` |
| `Config.String`, `Config.Int`, `Config.nested`, `Config.schema(…, path)` | A read-only view of the same entry, so code that takes a `Config`, a library's included, reads the worker's settings. | the settings above | `iii-effect-adapters/config` `layer(settings)` | **adapter built** | engine, test: `live/config.ts`, `tests/config.test.ts` |
| A setting changed while the worker runs | A `Config` read in a handler sees the new value on its next read. | `configuration::on-updated` | `iii-effect-adapters/config` | **adapter built** | engine, test: `live/config.ts`, `tests/config.test.ts` |
| `Config.withDefault`, the environment as fallback | A key the settings do not declare falls through to the worker's environment under the name it was read by. | nothing: in-process | `iii-effect-adapters/config` | **adapter built** | engine, test: `live/config.ts`, `tests/config.test.ts` |
| `ConfigProvider.constantCase` on the environment side | It would let `holdMinutes` fall back to `HOLD_MINUTES`. Not needed: `defineSettings` gives every field a default, so a declared key never falls through, and an undeclared one is a library's own name, read as the library spells it. | nothing: in-process | none | **does not fit** | test: survey, `tests/config.test.ts` (a declared setting wins over the environment) |
| `Config.Redacted("apiKey")` on a field that holds `secret://NAME` | The view resolves the reference on every read and returns a `Redacted`. | `secrets::resolve` | `iii-effect-adapters/config` | **adapter built** | engine, test: `live/config.ts`, `tests/config.test.ts` |
| A secret that does not resolve | The read fails with a `SourceError` naming the reference and the code, and neither `withDefault` nor the environment hides it. | `secrets::resolve` | `iii-effect-adapters/config` | **adapter built** | engine, test: `live/config.ts`, `tests/config.test.ts` |
| A layer that reads `Config` once (`layerConfig` of `@effect/ai-*`, `effect/sql`) | Effect reads the value when the layer is built, so it keeps the first value until it is rebuilt from `settings.changes`. | nothing | none | **does not fit** | engine: survey |
| `Redacted` from a reference (`resolveSecret`, `SecretRef`) | One call as this worker, nothing cached, printed as `<redacted:secret://NAME>`. | `secrets::resolve` | `iii-effect-adapters/secrets` `resolveSecret(ref)` | **adapter built** | engine, test: `live/secrets.ts`, `tests/secrets.test.ts` |
| `Redacted` in logs, spans and wide events | It prints as `<redacted>`, or `<redacted:label>` when it has a label, wherever Effect formats it. Put on the wide event with evlog's `set`, it arrives as `{}`. | nothing: in-process | none | **works as is** | engine: `live/secrets.ts`, survey. test: `tests/secrets.test.ts`, `tests/config.test.ts` |
| Writing a setting | `ConfigProvider` is read-only, so a worker changes a setting by calling `configuration::set`. | `configuration::set` | none | **does not fit** | source: survey |

- The consumers list is not a boundary between workers: any worker can add itself to a secret with `secrets::access` and read it. Any worker can also read any configuration entry, so settings hold references, never values.
- `Config.String` on a field that holds a reference returns the plaintext. Read secret fields with `Config.Redacted` or `resolveSecret`.
- The SDK records a handler's input and output on its trace span, masked by field name (and credential parameters inside URLs) only. Never return a resolved secret or send it as a payload.
- `env://NAME` reads the project's `.env`, else the secrets worker's environment, on the engine's host. The `Config` fallback reads the calling worker's own environment.
- Start-up values (`III_URL`, `OTEL_SERVICE_NAME`, `III_CONFIG_NAME`) always come from the environment. Each secret read is one call, which fails while the secrets worker or the engine is down.

### Logs, traces and metrics

| Effect capability | On iii it means | Backed by | Adapter | Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| `Effect.log*`, `Logger`, `Effect.annotateLogs` | Lines and annotations go on the invocation's one evlog wide event, which the engine stores as a log record in the invocation's trace. | `engine::logs::list` | none: `iii-effect` `layer` | **works as is** | engine: survey |
| `Effect.withLogSpan` | evlog's Effect logger does not carry log spans, so they land nowhere. | nothing | none | **does not fit** | engine: survey |
| Replacing the logger (`Logger.layer`, `OtlpLogger`) | Replacing the loggers removes evlog's, so `Effect.log*` leaves the wide event. Add a logger with `mergeWithExisting: true` instead. | nothing | none | **does not fit** | engine: survey |
| `Effect.withSpan`, `Effect.annotateCurrentSpan`, span events and links | Effect spans are OpenTelemetry spans exported to the engine's trace store. | `engine::traces::list`, `engine::traces::tree` | none: `iii-effect` `layer` | **works as is** | engine: survey |
| One trace across a `call`, a queue and HTTP (`Tracer.externalSpan`) | The caller's span is the parent of the callee's, through a call, an `enqueue` and the http worker. | the engine's `traceparent` routing | none: `iii-effect` `layer` | **works as is** | engine: survey, `live/queue.ts`, `live/http-api.ts` |
| `Metric.counter`, `Metric.gauge`, `Metric.frequency`, `Metric.withAttributes` | Read into the SDK's OpenTelemetry meter at each export and stored by the engine. | `engine::metrics::list` | `iii-effect-adapters/metrics` `layer()` | **adapter built** | engine, test: `live/metrics.ts`, `tests/metrics.test.ts` |
| `Metric.histogram`, `Metric.timer`, `Metric.summary` | A histogram arrives as `.count`, `.sum` and cumulative `.bucket{le}` counters, a summary as a gauge per quantile. | `engine::metrics::list` | `iii-effect-adapters/metrics` | **adapter built** | engine, test: `live/metrics.ts`, `tests/metrics.test.ts` |
| `Metric.enableRuntimeMetricsLayer` | Effect's fiber counters and gauges, through the same layer. | `engine::metrics::list` | `iii-effect-adapters/metrics` | **adapter built** | engine, test: `live/metrics.ts`, `tests/metrics.test.ts` |
| Native histograms (`OtelMetrics` from `@effect/opentelemetry`) | The SDK does not expose its metric reader, so a producer cannot be added. Reaching into a private field did store real histograms. | `engine::metrics::list` | none | **does not fit** | engine: survey |
| `Otlp.layerJson`, `OtlpTracer` to a collector beside the engine | Traces and logs go to one place only, whichever layer is merged last. Metrics can go to both. | nothing | none | **does not fit** | engine: survey |
| `ErrorReporter` | `serve` would report a failed invocation's cause, as `HttpEffect` does. Today a reporter sees nothing from a handler unless the handler wraps itself in `Effect.withErrorReporting`, and `runMain` turns off reporting of the worker's own exit. | `engine::logs::list` | a report in `serve` | **designed** | engine: survey |

- Metrics are not durable: the engine keeps at most 10,000 entries across all workers for one hour, in memory, and loses them when it restarts. Each metric name costs 60 entries an hour per worker.
- Values leave the worker every 60 seconds, so a worker that dies loses the last interval. The last value is stored twice at shutdown, and the final export has 3 seconds.
- The engine sees histograms as counters, so its histogram rollups and alerts do not apply.
- `Effect.logDebug` is dropped unless `References.MinimumLogLevel` is lowered, and `Effect.logError` in a handler that then succeeds marks the whole event as an error.
- A failed Effect child span puts `exception.stacktrace`, with host paths, into the engine's traces. With `OTEL_ENABLED=false` the metrics layer does nothing.

### AI

| Effect capability | On iii it means | Backed by | Adapter | Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| `Tool`, `Toolkit` from contracts | Each contract becomes a tool named by its id with `::` written as `__`, whose handler is a `call`. A failure goes back to the model as a tool result. | any function | `iii-effect-adapters/tools` `toolkitFromContracts(...contracts)` | **adapter built** | engine (scripted model), test: `live/tools.ts`, `tests/tools.test.ts` |
| `Tool.dynamic` for functions with no contract | Tools built from what `engine::functions::info` says about each function. The callee checks the parameters. | `engine::functions::info` | `iii-effect-adapters/tools` `toolkitFromEngine(ids)` | **adapter built** | engine (scripted model), test: `live/tools.ts`, `tests/tools.test.ts` |
| `LanguageModel.generateText`, `LanguageModel.generateObject` | One `router::complete` call per generation, with `response_format` for objects. The router picks the provider and holds the credential. | `router::complete` | `IiiLanguageModel.layer({ model })` | **designed** | engine, against a stand-in: survey |
| `LanguageModel.streamText` | Today one completion replayed as stream parts. Real streaming needs `router::chat` writing into a stream that `iii-effect` cannot open yet. | `router::chat` | `IiiLanguageModel` | **designed** | engine, against a stand-in: survey |
| `Chat` and `generateText` with a toolkit (the agent loop) | History and the loop live in the worker's memory. | nothing: in-process | none | **works as is** | engine (scripted model): `live/tools.ts` |
| An agent loop that survives a restart | The loop is handed to iii's harness, which is queue-backed and resumes. | `harness::send`, `harness::status` | a contract for `harness::send` | **designed** | source: survey |
| `Chat.Persistence` (`Chat.layerPersisted`) | Chat history kept in `state`: `layerPersisted` needs a `BackingPersistence`, which `Persistence.layerBackingKvs` gives over the `KeyValueStore` adapter. Not run. iii's session manager would be another store. | `state::*` | none beyond the `KeyValueStore` adapter | **works as is** | source: Effect's `Chat.ts`, `Persistence.ts` |
| `EmbeddingModel`, `TranscriptionModel` | `EmbeddingModel.make` over `router::embed` and `TranscriptionModel.make` over `router::transcribe`. | `router::embed`, `router::transcribe` | none | **designed** | source: survey |
| `Tokenizer` | The router only counts tokens, and a `Tokenizer` must return token ids. | `router::count_tokens` | none | **does not fit** | source: survey |
| GenAI spans (`Telemetry`) | `LanguageModel.generateText` and its tool calls are spans in the engine's trace. | `engine::traces::tree` | none | **works as is** | engine, against a stand-in: survey |
| `McpServer`, `McpClient` | iii's `mcp-server` already offers every function as a tool, and `mcp-client` registers an outside server's tools as functions that `toolkitFromEngine` picks up. | `mcp-server`, `mcp-client` | none | **does not fit** | source: survey |
| Provider packages used directly (`@effect/ai-openai`, `@effect/ai-anthropic`, `@effect/ai-openai-compat`), and `DecisionModel` | The worker speaks the vendor's format itself, with the key from `resolveSecret`, for what the router cannot carry. A `DecisionModel` comes only from such a package; the router has no function for it. | `secrets::resolve` | none | **designed** | source: survey |

- The engine has no model access today: `router::models::list` returns no models. No real model has called these tools.
- The agent loop is not durable, and tool calls carry no idempotency key. A worker that dies mid-loop loses the turn, and calls already made stay made.
- Engine tools are untyped: a typed failure reaches the model as `undecodable_failure` naming only its tag.
- Effect's OpenAI and Anthropic providers send tools as strict by default. They rewrite the schema of a tool built from a contract, but send a tool built from the engine's JSON Schema as it is, which strict mode can refuse: pass `strictJsonSchema: false` for those. Read in the providers' source; not tested with a real provider.
- The router has no `tool_choice`, so forcing a tool call needs a provider package.

### HTTP

| Effect capability | On iii it means | Backed by | Adapter | Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| `HttpApi` with `HttpApiBuilder.group` | Each endpoint is an iii function routed by an `http::on-request` observer, so every request is an invocation with a wide event and a trace. | `http::on-request`, `engine::channels::create` (by the http worker) | `iii-effect-adapters/http-api` `serveHttpApi(api, { prefix })` | **adapter built** | engine, test: `live/http-api.ts`, `tests/http-api.test.ts` |
| An `HttpRouter` app | The same, with each route named by hand, because a router cannot be listed. | `http::on-request` | `iii-effect-adapters/http-api` `serveHttpRouter(appLayer, routes)` | **adapter built** | engine: `live/http-api.ts` |
| `OpenApi.fromApi` | Each endpoint's params, query, headers and JSON body are documented in its `request_format`. Decoding stays the API's own. | the engine's function registry | `iii-effect-adapters/http-api` | **adapter built** | test: `tests/http-api.test.ts`. engine: survey |
| `HttpServerResponse.stream`, server-sent events | Chunks go out through the http worker's response stream. | `http::on-request` response stream | `iii-effect-adapters/http-api` | **adapter built** | engine, test: `live/http-api.ts`, `tests/http-api.test.ts` |
| Binary bodies, `Multipart`, `HttpServerResponse.setCookie` | Request bodies arrive as the exact bytes, binary answers go through the stream, and repeated `Set-Cookie` survives on buffered answers. | `http::on-request` request and response streams | `iii-effect-adapters/http-api` | **adapter built** | engine: `live/http-api.ts` (a binary answer), survey (`Multipart`). test: `tests/http-api.test.ts` (exact request bytes, `Set-Cookie`) |
| `HttpMiddleware`, `HttpApiMiddleware` | Middleware runs inside the invocation as usual. | `http::on-request` | none beyond the `HttpApi` adapter | **works as is** | engine: survey (tracer middleware only) |
| `HttpRouter.toWebHandler`, `HttpEffect.toWebHandler` | A web `Request` to `Response` function with no port, for tests. | nothing: in-process | none | **works as is** | test: survey |
| `HttpServer` with `NodeHttpServer.layer` | A port of the worker's own, which the engine does not see. `NodeHttpServer` is in `@effect/platform-node`, which no package here installs. | nothing | none | **works as is** | assumed |
| `HttpClient` with `FetchHttpClient.layer`, and clients on it (`HttpApiClient`, `GraphQLClient` over `GraphQLProtocol.layerHttp`) | Outbound HTTP from the worker's host, in the same trace as the invocation. `FetchHttpClient` is in `effect` and needs no platform package. | nothing | none | **works as is** | engine: survey (`HttpClient`). source: Effect's `HttpApiClient.ts`, `GraphQLProtocol.ts` |
| `HttpClient` over `web::fetch` | Requests leave from the engine's host through its SSRF guard and size limits, one call per request. | `web::fetch` | `layerWebFetch` | **designed** | test, against a stand-in: survey |
| WebSockets (`upgrade` on an `HttpServerRequest`, a `SocketServer`) | The http worker has no upgrade path: one request in, one answer or one stream out. | nothing | none | **does not fit** | source: survey |

- The http worker refuses request bodies over 16 MiB with 413, keeps only the last value of a repeated query key or request header, and matches only `:name` path segments.
- An answer the app gives, 4xx and 5xx included, is a successful invocation. A defect fails it, and its message, host paths removed, reaches the HTTP client.
- One worker per route: a second one fails with `HTTP_ROUTE_CONFLICT` or `OBSERVER_ID_CONFLICT`, so there is no load balancing. Routes answer 404 while the worker is gone and come back when it restarts under the same name.
- A stream's timeout is per idle gap, not total, and every open stream counts against the http worker's limit of 1,024 requests. A streamed answer sends headers as a map, so repeated `Set-Cookie` collapses to the last one.
- Nothing is durable: a request in flight when the worker dies or the engine restarts is lost.

### Cluster

| Effect capability | On iii it means | Backed by | Adapter | Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| `Entity.make` across workers (messages for one id run in order) | An entity's client needs `Sharding`. iii does it another way: a function plus a `state` scope, fed by a FIFO queue grouped by the id. | `queue::define` with `type: "fifo"` and `message_group_field`, `engine::queue::enqueue`, `state::*` | none: a FIFO config of `defineQueue` | **does not fit** | engine: survey (iii's queue called directly, not through `defineQueue`) |
| Cluster entities and singletons inside one worker (`TestRunner`, or `SingleRunner` with SQL) | They run in memory, and the engine sees none of the entity traffic. They are durable only with SQL storage. | nothing: in-process | none | **works as is** | engine: survey |
| `Sharding` and runners (`SocketRunner`, `HttpRunner`, `RunnerHealth`) | The engine gives a function id one host and no failover, so there is nothing to shard across. | nothing | none | **does not fit** | engine: survey |
| `Singleton.make` | It needs `Sharding`. iii already gives one owner: one worker instance owns its functions, because the engine refuses a second. | the engine's function registry | none | **does not fit** | engine: survey. source: Effect's `Singleton.ts` |
| `ClusterCron.make` | It needs `Sharding`. `schedule` does the job on the engine's cron; its `missed` option runs once for all missed fires, where ClusterCron with `calculateNextRunFromPrevious` runs each one in order. | `cron::on-tick` | `iii-effect-adapters/schedule` | **does not fit** | source: Effect's `ClusterCron.ts`. engine: `live/schedule.ts` (`missed`) |
| `DeliverAt` | The queue has no per-message delay. A delayed message is the one-shot timer under Scheduling. | nothing | none | **does not fit** | engine, source: survey |
| `MessageStorage`, `RunnerStorage` on `state` | They need transactions across keys and queries by shard, and `state` has one atomic step on one key. | `state::*` | none | **does not fit** | source: survey |
| `SqlMessageStorage`, `SqlRunnerStorage` | Cluster's SQL storage in the engine's database, with `nested: "join"` for its migrations. | `database::*` | none beyond the `SqlClient` adapter | **works as is** | engine: survey (migrations and an empty read only) |
| `ClusterWorkflowEngine` | Effect's most tested workflow engine, with SQL storage polled every 10 seconds and nothing visible in the engine. | `database::*` | none beyond the `SqlClient` adapter | **works as is** | source: survey |
| `EntityProxy`, `EntityProxyServer` | One contract per entity RPC with the entity id in the payload, derived from the entity's protocol. | `serve` from `iii-effect` | none | **designed** | engine: survey (written by hand) |

- iii has no de-duplication of a repeated message, no reply to whoever enqueued, no delayed delivery and no lease that expires by itself.
- The read-modify-write on `state` behind an entity is safe only because the FIFO queue runs one message per id at a time. A direct `call` bypasses that, and through a standard queue the same test lost 2 of 11 updates.
- Cluster inside a worker loses mailboxes and entity state on restart unless it has SQL storage.
- If a worker ever has to run as more than one instance, cluster is the only thing here that shards, and it brings its own SQL and sockets beside the engine.

### Everything else in the package

| Effect capability | On iii it means | Backed by | Adapter | Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| Core: `Effect`, `Layer`, `Scope`, `Ref`, `SubscriptionRef`, `Deferred`, `Fiber`, `Match`, `Option`, collections, `DateTime`, `Graph`, `ExecutionPlan` | Pure or in-process, inside one invocation or one worker. | nothing: in-process | none | **works as is** | test: survey |
| `Pool`, `Resource`, `RcRef`, `ScopedRef` | Built in a layer, one is shared by every invocation of the worker. Built inside a handler, it is released when the invocation's scope closes. | nothing: in-process | none | **works as is** | source: `iii-effect/src/serve.ts` |
| `ManagedRuntime.make` | A runtime for code that is not Effect. A worker starts with `runMain`; a `ManagedRuntime` that also builds `iii-effect`'s `layer` opens a second connection under the worker's name. | nothing: in-process | none | **works as is** | source: Effect's `ManagedRuntime.ts`. assumed (the second connection) |
| `FileSystem`, `Path`, `Glob` | Files on the worker's host, not the engine's. Files elsewhere are reached by calling `shell::fs::*` or `sandbox::fs::*` through contracts. `Path.layer` and `Glob` are in `effect`; a real `FileSystem` needs `@effect/platform-node`, which no package here installs. | nothing: in-process | none | **works as is** | source: survey, Effect's `FileSystem.ts` |
| `ChildProcess`, `ChildProcessSpawner` | Processes on the worker's host, with the spawner from `@effect/platform-node` (not installed here). A spawner over `shell::exec` is possible but not built. | nothing: in-process | none | **works as is** | source: survey |
| `Terminal`, `Stdio`, `Console` | The worker's own output. `Console` works with `effect` alone and goes to stdout, not to the wide event. `Terminal` and `Stdio` need `@effect/platform-node`. | nothing: in-process | none | **works as is** | source: survey |
| `effect/socket`, `effect/net`, `effect/workers`, `effect/devtools` | Sockets, DNS, threads and the DevTools client on the worker's host, invisible to the engine, each with its layer from `@effect/platform-node`. `effect/workers` has nothing to do with iii workers. | nothing: in-process | none | **works as is** | source: survey |
| `effect/cli`, `effect/crypto`, `effect/jose`, `effect/encoding`, `effect/protobuf` | Pure or local. Keys come from `resolveSecret`, a webhook HMAC reads the raw `request_body` bytes, and protobuf travels as base64 strings. | nothing: in-process | none | **works as is** | source: survey |
| `TestClock` with `testLayer()` | A served handler that sleeps an hour finishes when `TestClock.adjust` reaches the hour, with no engine. | `testLayer()` from `iii-effect` | none | **works as is** | test: survey |
| `Runtime.makeRunMain`, `NodeRuntime.runMain` | `runMain` from `iii-effect` is `makeRunMain` with its own signal handling and teardown, and needs no platform package. Use it. | nothing: in-process | none | **works as is** | source: `iii-effect/src/main.ts` |
| `LayerMap` | One resource per account, built on first use and dropped when idle, which fits functions that take the account as an argument. | nothing: in-process | none | **works as is** | test: survey |
| `Random` | In-process and not replayable, which matters only inside a durable workflow. | nothing: in-process | none | **works as is** | source: survey |
| `effect/ui`, `Atom`, `AtomRegistry`, `AtomRpc`, `AtomHttpApi` | Browser and native UI state. A worker has no render loop. | nothing | none | **does not fit** | source: survey |
| `effect/chat` with a platform adapter (`@effect/chat-slack` and others) | Posting is outbound HTTP from the worker. A platform's webhook (`SlackChat.layerWebhook`) mounts on an `HttpRouter`, which `serveHttpRouter` can put behind the engine. Discord's gateway is a websocket of the worker's own. Not run. | `http::on-request` for webhooks | none beyond the `HttpRouter` adapter | **works as is** | source: Effect's `effect/chat`, the Slack adapter. assumed |

- These modules act on the worker's host. The engine does not see them unless the code calls a function.
- `Console` output does not reach the wide event. Use `Effect.log*`.

## What iii guarantees underneath

Every "durable" in the matrix rests on these. All measured on iii 0.27.1 (`state` 0.23.5, `queue` 0.22.6, `cron` 0.22.4) on a scratch engine that was killed and restarted for the purpose.

| Piece | What holds | What does not |
| --- | --- | --- |
| `state` | `compare-and-set` is atomic on one key: of 20 writers racing for one key, exactly one won. Without `expected` it writes only if the key is absent. Values are compared as JSON whatever the key order. No size limit by default (50 MB worked); listing 10,000 keys took 4 ms. | **A confirmed write is not on disk yet.** The worker saves every 5 seconds by rewriting the whole scope file, without fsync. Killed with `kill -9` right after a `set`, the write was gone; over two 7-second runs the last 0.7 to 0.8 s of writes were lost. No expiry on keys, no change across two keys at once, no delete of a whole scope. A stored `null` reads as absent. |
| `state`, flushed | A worker that claims a private namespace (`state::claim-namespace`) gets a compare-and-set of its own that takes `durable: true` and saves every changed scope before it answers. A write followed by it survived a kill 0 to 7 ms later. | The claim cannot be undone through any function. Each flush rewrites every changed scope whole. Still no fsync, so power loss stays open. |
| `state::on-changed` | Delivers old and new value to observers. | At most once, out of order, and nothing is kept for an observer that was away. |
| `queue`, a named function queue (`queue::define` + `engine::queue::enqueue`) | A message is stored before the enqueue returns and survived a kill of the queue worker 0 ms after. A message for a function nobody serves yet is held until someone does. A failed handler is retried with backoff, then the message goes to a dead-letter queue that can be redriven. FIFO per group when a group field is configured. | At least once: a message in flight when the consumer, the queue worker or the engine dies is delivered again, and the repeat can run while the original still does. **No delayed delivery**: `queue::define` and `engine::queue::enqueue` refuse a `delay_seconds` field (only a topic subscription's `queue_config.delay_seconds` is accepted, and it is ignored). No de-duplication: two enqueues with one `messageReceiptId` were both delivered. No function deletes a queue definition. |
| `queue`, a topic (`iii::durable::publish` + observers of `queue::on-message`) | At least once with retries while the subscriber is there. | **Loses messages.** A subscription keeps taking messages for about 30 seconds after its worker goes, and keeps what it took only for a worker that comes back with the same observer id: a 20 s gap lost nothing, while what was published during 36 s and 50 s gaps never arrived. A message published while nobody subscribes is never delivered. |
| `cron` | A tick per second-resolution expression, fired 1 to 3 ms after its second (the handler ran about 10 ms after it). A seven-field expression with a year fires once. The SDK registers observers again after an engine restart. `engine::observers::list` shows each observer, its expression and its fire count. | UTC only. Nothing on disk: **a tick during downtime is never replayed**, and a one-shot expression whose time has passed is refused. Every observer gets every tick. |
| A call | A worker killed mid-invocation: its caller gets `invocation_stopped` within a few milliseconds (1 and 3 ms after the kill in two runs). | **A call in flight when the engine dies hangs until the caller's own timeout**, then fails with `TIMEOUT`; the callee may have finished, and its answer goes nowhere. The engine never retries a call. |
| A function id | One host per id in a namespace. A second worker registering the same id is refused; a second process with the same worker name is refused outright. | No load balancing and no failover: when the host dies, calls fail with `function_not_found` until it is back. |
| An engine restart | `iii compose --up`, which owns the engine process, stops every worker cleanly when that process dies (and then exits itself), so `state` flushes: 69 of 69 writes made just before an engine kill survived. Compose restarts a dead worker in 130 to 300 ms. The SDK reconnects with backoff (1.3 s after a 7 s outage, 7 s after a 45 s one) and registers its functions and observers again. | A worker outside the engine's Compose project does not get the clean stop. Compose gives up on a worker after 5 crashes that each come within 60 s of a start. |

What follows for anything built here:

- **A durable timer does not exist in iii.** (`harness::on-timer` is armed in memory from its observer's arguments.) It has to be a record plus something that looks at the records: here, a deadline in `state` and a sweep on a cron tick, which catches up after any downtime.
- **Exactly-once does not exist anywhere in it.** The honest unit is "recorded once, run at least once".
- **An engine that restarts itself for an update**, if it goes through Compose as the restarts here did, is a clean stop of every worker in the Compose project, a gap of some seconds in which ticks are skipped and calls hang, and a reconnect. What was written before it is kept. What has to survive it must not depend on a tick at one exact second, nor on a call in flight.

## When an answer is lost

A call can be applied and its answer never arrive: the connection drops, or the caller's timeout fires first. The caller sees a failed call. If it sends the write again, the write must not take effect twice, and the caller must not mistake its own first write for someone else's. Each write the adapters send was tested for exactly this, by letting the write land and then failing the call.

| Adapter | Write | Does the adapter retry it? | After a lost answer | Proof (test name) |
| --- | --- | --- | --- | --- |
| Key-value store | `set` (`state::set`) | No | reported as failed (`KeyValueStoreError`, the `TIMEOUT` as cause); the write may have been applied; the caller decides (sending it again is harmless) | set, remove and modify whose answer was lost fail, sent once, and the store holds the write |
| Key-value store | `remove` (`state::delete`) | No | reported as failed; the write may have been applied; the caller decides (sending it again is harmless) | same |
| Key-value store | `modify`, `modifyUint8Array` (compare-and-set) | No (only a lost race is tried again) | reported as failed; the write may have been applied; the caller decides (running it again applies `f` twice) | same |
| Key-value store | `clear`, `clearPrefix` (one delete per key) | No | reported as failed; that key's delete was applied, deletes not yet sent stay undone; the caller decides (running it again is harmless) | clear and clearPrefix whose delete answer was lost fail, and that key is gone |
| Rate limiter store | a consume's compare-and-set | Yes: reads the key back once | applied once (recognised by its id on retry), also when other consumes wrote on top of it first, up to 32 of them | a consume whose compare-and-set landed but timed out counts once and succeeds; a consume whose answer was lost counts once though another consume wrote on top of it |
| Lock | claim of a free key | Yes: the next try | applied once (recognised by its holder id on retry, renewed, then used) | a claim that landed but timed out is found by its own id and renewed before the section runs |
| Lock | takeover of an expired claim | Yes: the next try | applied once (recognised by its holder id on retry, renewed, then used) | a takeover of an expired claim whose answer was lost is renewed, and the section runs once |
| Lock | renewal of its own claim | Yes: the next try | applied once (recognised by its holder id on retry, renewed again) | a renewal whose answer was lost is renewed again, and the section runs once |
| Lock | give-back by a waiter that gives up | Yes: reads the key back once | applied once (the claim is found by its holder id and freed) | a waiter that times out gives back a claim whose answer it lost |
| Lock | release | No | applied: the lock is free; the release is logged as failed and the section's result is returned | a release whose answer was lost still freed the lock, and the section's result stands |
| Schedule | `claim` of a fire across copies | Yes: reads the key back once | applied once (recognised by its id on retry): the fire runs once | with a claim, a fire whose claim answer was lost runs once |
| Schedule | `missed` record moved by a tick | Yes: reads the key back once | applied once (recognised by holding exactly this fire's time on retry): the fires missed before it are caught up once | a tick whose record answer was lost still catches up the fires before it, once |
| Schedule | `missed` record moved by a check | Yes: reads the key back once | applied once (recognised by holding exactly this fire's time on retry): the missed fire runs once | a check whose answer was lost still runs the missed fire, once |
| Queue | `enqueue` (`engine::queue::enqueue`) | No | reported as failed (`CallFailed` `TIMEOUT`, no receipt id); the message may have been stored; the caller decides (enqueueing it again can deliver it twice) | an enqueue or define whose answer was lost fails with TIMEOUT, sent once, and stays applied |
| Queue | `define` (`queue::define`; also at `consume` start, which then fails the layer) | No | reported as failed; the write may have been applied; the caller decides (sending the same config again is harmless) | same |
| SQL client | a plain write (`database::execute`) | No | reported as failed (`UnknownError`, not retryable, says it may have been applied); the write may have been applied; the caller decides | a plain write whose answer was lost is an UnknownError, not retryable, and applied once |
| SQL client | a statement in a transaction | No | reported as failed (`StatementTimeoutError`); the transaction is rolled back, so nothing was applied and running it again is safe | a statement in a transaction whose answer was lost rolls the transaction back |
| SQL client | commit | No (one rollback checks whether it ran) | reported as failed (`UnknownError`, not retryable); the write may have been applied; the caller decides | a commit whose answer was lost is an UnknownError, not retryable, and committed once |

`secrets`, `config`, `tools`, `http-api`, `stream` and `metrics` write nothing to `state`. A tool call or an HTTP request that its caller sends again is the caller's business.

The workflow engine retries every journal call by itself, so each of its writes has to come through. When a call is retried, a stored record equal to what it sent counts as its own write (on a first attempt it does not: a completion delivered twice must not wake the run twice):

| Write | After a lost answer | Proof (test name) |
| --- | --- | --- |
| `exec` created (an execution starts) | The retry finds its own record and counts it as written; the run starts once and its activity runs once. | exec created, answer lost: the retry finds its own record and the run starts once; the step runs once |
| `exec` result: suspension (a run parks) | The retry finds its own result and counts the swap as done; the run parks, its row goes, and the approval completes it (body ran twice: start and one wake). | exec suspension recorded, answer lost: the run still parks and its row goes; the approval completes it |
| `exec` result: final | The retry finds the result already there and writes nothing; the result is recorded once. | exec result recorded, answer lost: the retry finds the result recorded and does not write it again |
| `act/<name>/<attempt>` | The retry finds its own record and goes on; the activity does not run again (1 run). | act recorded, answer lost: the retry finds its own record; the activity does not run again |
| `def/<name>` (a deferred completed from outside) | The retry finds its own record; the caller completing it is told it succeeded, and the run is woken once. | deferred recorded, answer lost: the completer succeeds and the run is woken once |
| `def/DurableClock/<name>` (a clock fires) | The retry finds its own record; the run is woken and the step after the sleep runs once; nothing is left for a sweep. | fired clock's deferred recorded, answer lost: the run is woken and the step after the sleep runs once |
| `def/Workflow/InterruptSignal` (interrupt of a run in flight) | **Was wrong, fixed.** Before: the retry read its own signal as someone else's and returned without telling the run, so `interrupt` reported success while the run went on and completed normally. Now: the retry counts the signal as its own; the run stops, its next activity never runs, and the execution ends interrupted. | interrupt signal recorded while the run is in flight, answer lost: the run still stops; the next activity never runs |
| `run/<id>` created | The retry finds its own row and counts it as written; the run starts once, the row goes, and a sweep finds nothing. | run row written, answer lost: the retry finds its own row; the run starts once and the row goes |
| `run/<id>` and `def/<name>` both written | Both retries find their own records; the completer succeeds and the run completes without waiting for a sweep. | run row and deferred both written, answers lost: the completer succeeds and the run completes without a sweep |
| `run/<id>` turned explicit (interrupt or resume) | The retry finds the row already explicit; the interrupt still stops the run. | run row turned explicit by an interrupt, answer lost: the run still stops; the next activity never runs |
| `run/<id>` failed-run count | Counted once, not twice; the row is stuck only at the limit. | failed run counted, answer lost: counted once, not twice; stuck only at the limit |
| `run/<id>` marked stuck | Marked once; the sweep skips it, and `resume` still clears it and completes the run. | run marked stuck, answer lost: marked once; the sweep skips it and resume still clears it |
| `run/<id>` failed-run count cleared | The row is clean; the run parks once and its row goes; the approval completes it. | failure count cleared, answer lost: the row is clean, parks once and goes; the approval completes it |
| `run/<id>` deleted (a run parks) | The delete is retried and answers null; the row is gone, and a later completion still wakes the run. | run row deleted as the run parks, answer lost: the row is gone and a later completion still wakes it |
| `run/<id>` deleted (a run completes) | The delete is retried and answers null; nothing is left for a sweep to replay. | run row deleted at completion, answer lost: the retried delete answers null; nothing is left |
| `run/<id>` deleted by a sweep (a completion for an execution that never started) | The delete is retried and answers null; the next sweep finds nothing. | run row of a completion for no execution deleted by a sweep, answer lost: the retry answers null; the next sweep finds nothing |
| `clock/<id>/<name>` created | The retry finds its own row and writes nothing; the timer is armed with the first deadline. | clock recorded, answer lost: the timer is armed with the first deadline; the sleep ends once |
| `clock/<id>/<name>` deleted once fired | The delete is retried and answers null; no sweep fires the clock again. | clock row deleted once fired, answer lost: the retried delete answers null; no sweep fires it again |
| `parent/<child>/<parent>` created | The retry finds its own row; the child's completion wakes the parent and the row goes. | parent row written, answer lost: the retry finds its own row; the child wakes the parent and the row goes |
| `parent/<child>/<parent>` deleted after the wake | The delete is retried and answers null; no sweep wakes the parent again. | parent row deleted after the wake, answer lost: the retried delete answers null; no sweep wakes the parent again |
| Flush after a write (`flush: true`) | The flush is retried and the write counts as done: it was sent once, and the activity ran once. | flush after the activity's record, answer lost: the flush is retried and the write counts as done |
| The journal itself: `create`, `swap`, `remove` | `create` answers "this call wrote it", `swap` answers "swapped", and `remove` is retried and answers null. | journal: a create whose answer is lost …; journal: a swap whose answer is lost …; journal: a delete whose answer is lost … |

What stays open:

- **A call that lands late**, after its caller gave up and read the key back, is covered in tests for the schedule's `claim` and the rate limiter, and nowhere else. On a real engine neither a lost nor a late answer was produced; both are simulated in the test layer.
- **`sql-client`: a lost answer on opening a transaction** leaves a transaction open in the database worker that no client can close, because the worker returns the transaction's id only in the answer that was lost. It holds SQLite's write lock until its deadline (30 seconds by default).
- **`schedule`: the missed-fire record holds only a time**, so two runs recording the same fire at the same moment cannot be told apart, and that fire can run twice. With `claim`, a copy still on an older version of the adapter does not recognise the new claim; upgrade copies together.
- **`schedule`: the catch-up check trusts the worker's clock.** A worker whose clock runs more than the grace (5 seconds) ahead of the engine's host can run a fire early and then skip its ticks. Seen on a test clock only.
- **Workflows: compensations and finalizers run at least once.** They run before the final result is saved, so a save that fails makes the replay run them again.
- **`key-value-store`: `modify` is not retried**, because running the caller's function again would apply it twice. The caller gets the failure and decides.

## One copy of everything

iii runs one process per worker name and one host per function id. A second process under the same name is refused (`WORKER_NAMESPACE_CONFLICT`) and the SDK stops it; a second worker offering an id that is taken is refused for that id (`FUNCTION_NAMESPACE_CONFLICT`); and when the host dies, calls fail until it is back. So nothing on iii runs as two copies today, and that decides several rows of the matrix:

- **`effect/cluster` has nothing to stand on.** Sharding spreads entities over several runners of one kind; there is only ever one. `Entity`, `Singleton`, `ClusterCron` and runner health all assume a set of runners. A singleton is what every worker already is.
- **The workflow engine needs no lease.** The process that holds the worker's name is the only one that can be sent the sweep, so it is the only one that replays a run.
- **A cron job runs in one place.** Skipping an overlapping run is decided in the process, which is enough. `claim` matters only for the same job in two namespaces.
- **The lock and the rate limiter are for different workers** sharing one key, and for a worker and its own successor during a restart. They are not for copies of one worker, because there are none.
- **An HTTP route has one owner.** A second worker registering the same method and path fails to start.
- **Nothing scales out by adding copies.** Work that outgrows one process has to be split by function, by namespace, or behind a queue whose consumer is one worker.

## The design questions

Each has a recommendation, the evidence, and the decision that stays with the maintainer.

### 1. Contracts and `effect/rpc`

**Recommendation: keep `defineFunction` contracts as the one way to write a function. Do not rebuild `serve` and `call` on `RpcServer` and `RpcClient`. Take from `effect/rpc` the three things contracts lack: streaming results, an id kept as a literal type, and conversion to and from an `Rpc`.** A prototype of contracts written as `Rpc`s was built and run on an engine to decide this. It is not in this repository, because nothing should use it; what it showed is below.

Four shapes were weighed against how iii works: every function is addressed by id, listed with its schemas, called by programs that are not Effect, observed by others, and permitted per id.

| Shape | Result |
| --- | --- |
| One multiplexed function per worker carrying RPC messages (a classic transport) | Loses per-function schemas in `engine::functions::info`, observers by id, callers that are not Effect, and permissions per function. Not built. |
| `Rpc` as the type only, dispatch hand-written | Loses `RpcMiddleware` (`RpcServer` applies it internally and does not export that step) and streaming. Today's code under another type. Not built. |
| A `Protocol` pair for `RpcServer` and `RpcClient` over iii, one function per `Rpc` | Ran on an engine during the survey. iii's own codes (`TIMEOUT`, `function_not_found`, `FORBIDDEN`) arrived as text inside `RpcClientError`, invalid input became a defect, and a second failure format appeared on the wire. Dropped for the next shape. |
| **`Rpc` as an authoring front over contracts**: each `Rpc` becomes a contract served by `iii-effect`'s own `serve`, and the client sends through `call` | Built as a prototype, run on an engine. |

What the fourth shape showed on an engine, with the same worker served both ways side by side:

- **Nothing changes on the wire.** A caller that is not Effect gets the same bytes from both versions for a result, a typed failure, a defect and bad input, apart from the function id.
- **The engine shows the same function.** `engine::functions::info` gives the same description and formats for both.
- **iii's failures stay typed.** A missing function is `CallFailed{function_not_found}` from both clients; a typed failure arrives as its own class.
- **Streaming works.** A streaming `Rpc` answers with an iii stream: 20 chunks arrive as they are made, and a reader that takes 3 stops the producer after 4.
- **The rest of `serve` applies for free**: the wide event, the caller's trace, the check that refuses `Schema.Number`, and the drain at shutdown (a 200 ms `Rpc` with a 1 s grace finishes; a 2 s one with a 50 ms grace gives its caller `CallFailed{interrupted}`).
- **Cost per call is noise**: 0.16 to 0.22 ms either way over 1,000 sequential calls, with OpenTelemetry off.
- **What it does not carry.** A typed failure inside a stream travels as a last JSON line before the abort, because the engine replaces an abort's reason with its own, so a chunk that looks like that line is misread. A streaming `Rpc` outlives its invocation: the wide event says success at the first chunk, and closing the worker cuts a running stream at once.

So "should a contract be an `Rpc`, to shrink the hand-written wire?" has a plain answer: **no, because the wire is not what `effect/rpc` would replace.** The SDK forces `invocation_failed` and keeps only the message, so the envelope in `wire.ts` stays whichever type sits on top. What is left to decide is smaller: whether `iii-effect` should offer `Rpc` as a second way to write functions at all.

|  | For offering `Rpc` as a second way | Against |
| --- | --- | --- |
|  | Effect's own ecosystem takes or makes an `Rpc` or an `RpcGroup`: `WorkflowProxy` and `EntityProxy` make groups, `AtomRpc`, `OpenRpc` and `RpcTest` take them. `effect/ai` tools do not take one; the prototype converts with `toTool`. `RpcMiddleware` is a typed, composable form of "run this before every handler". A group is a natural unit to prefix, merge and hand to a client. | Two ways to write the same function, in a repository whose rule is one obvious way. `effect/rpc` is marked unstable, and contracts are about 120 lines over `Schema`. Rpc headers do not cross iii (`serve` does not hand a call's `metadata` to the handler), so middleware cannot read anything about the caller. `yield* EvlogLogger` in an `Rpc` handler makes its layer need a logger when it is built, because of how `effect/rpc` types handlers. Each call gets two extra spans. |

What contracts lack, and where each comes from without a second way:

| Wanted | Without `Rpc` |
| --- | --- |
| Streaming results | `iii-effect-adapters/stream`: a contract field typed `IIIStream`, an Effect `Stream` on both sides. Built, run on an engine. |
| A check before every handler | The guard hook in `serve`. |
| An in-memory test server | `testLayer()`. |
| Feeding Effect modules that take an `Rpc` | `toRpc` / `fromRpc`, about 130 lines in the prototype. It needs `defineFunction` to keep the id as a literal type; today the conversion needs a cast. |

**Where the rules check goes if contracts move anyway.** It does not move. An `Rpc`-served function goes through `serve`, so the order is: `serve` decodes the payload, the guard hook runs (where `rules::decide` is asked), then `RpcServer`, each `RpcMiddleware`, and the handler. The rules check sits before any middleware, and the payload is decoded once (a test in the prototype shows the single decode; the guard's position is read from `serve.ts`, since the hook is a private constant). A rules check does not depend on this decision.

What would change the recommendation: `effect/rpc` being declared stable, together with a worker that needs what only it gives (client-side middleware, `Rpc.fork`, acknowledged streaming); or iii's SDK letting a handler choose its error code and carry structured data, at which point both envelopes go and Effect's own exit encoding could be the wire.

**Decisions owed:**

1. Contracts stay the one way to write a function? Recommended: yes. The counter-argument: Effect's ecosystem is built on `Rpc`, and every module that takes one will need a conversion.
2. Make `defineFunction` keep its id as a literal type (`const Id extends string`)? Recommended: yes. It is a type-only change to `contract.ts`, and it is what typed clients, `toRpc` and tool names all need.
3. Move `IIIStream` into `iii-effect` itself, so a streaming function needs no second package? Recommended: yes, once a worker uses it.
4. Hand a call's `metadata` to the handler in `serve`? Recommended: yes, whatever is decided above: the rules check and any middleware will want to know more about a call than its payload.

### 2. Workflows

**Recommendation: use Effect's workflow module for durable work in a worker, on the iii-backed engine in `packages/iii-effect-workflow`. It is built, and a workflow that sleeps, waits for an answer and is cut mid-step finishes through a killed worker, a killed state worker and an engine restart.** Say "recorded once, run at least once", never "exactly once".

#### What was built

An implementation of Effect's `WorkflowEngine` service, about 1,800 lines, so every workflow written with `effect/workflow` runs on it unchanged:

- **The journal is iii's `state`.** One scope per execution (`workflow.<worker>/<execution id>`), holding the execution's payload and result, one record per activity attempt and one per deferred, as JSON a person can read with `state::get`. A small second scope (`workflow.<worker>.pending`) holds what still needs attention: runs in flight, clocks not yet fired, parents to wake. Every write is "only if absent" or "only if still what I read", so the first write wins.
- **A step is asked of the journal before it runs.** On every wake the workflow's code runs again from the top, and each `Activity`, `DurableClock.sleep` and `DurableDeferred.await` gets its recorded result back. That is Effect's own replay, unchanged.
- **A waiting step is completed by a function call.** The worker author writes an ordinary function whose handler calls `DurableDeferred.succeed`. A person's answer or a webhook is that function being called. Nothing generic is exposed.
- **Sleeps are records, not timers.** A clock is a row with a deadline. While the worker lives, an in-process timer calls the sweep at the deadline. The sweep is one function, `<worker>::workflow::sweep`, that the engine's cron calls every 10 seconds: it fires every clock that is due and replays every run a stopped process left. Recovery after any restart is the first sweep.
- **One owner.** Runs happen in the worker that hosts the workflow. iii allows one host per function id and one connection per worker name, which is the only ownership it offers, and it is enough.

#### Can the journal live in iii itself?

**Yes, in `state`, with the flush on. It does, and this is what it survived** (iii 0.27.1; `live/order.ts` and `live/flush.ts` in the package are the scripts):

| Fault | Result |
| --- | --- |
| Worker killed (`kill -9`) during a durable sleep | Finished. The clock fired on the next process's first sweep, 1.9 to 2.9 s after its deadline when the worker came back 1.5 s after it. Same on the engine the workers run on: 1.9 s. |
| Worker killed mid-activity | Finished. That activity ran again; the activity recorded before it did not. Predicted and counted in every run: `charge` 1, `ship` 2. |
| Waiting for an answer, then answered by a function call | Finished, and the result was read back. |
| Started again with the same payload | The same execution; nothing ran. |
| **Engine stopped while a run slept, started again after the deadline** | Finished without anyone touching the worker. The SDK reconnected by itself and the run's next step completed 4.8 to 10.7 s after the deadline (six runs). This is what an unattended engine restart should look like. |
| State worker and workflow worker killed together right after an answer was acknowledged, flush on | The answer was on disk; the workflow completed. |
| The same with flush off | **The answer was gone and the workflow stayed parked**, though the function that gave the answer had been told it succeeded. |

What "in `state`" costs and what it does not give:

- **Flush is what makes it safe, and it is on by default.** Without it `state` confirms a write up to 5 seconds before saving it. With it each journal write is saved before it is confirmed: 0.33 ms a write against 0.10 ms. The flush is a side door: the worker claims a private state namespace, which iii cannot undo, and each flush also saves every other worker's unsaved scopes, so its time depends on them (229 and 324 ms once, with 2,000 other scopes unsaved).
- **No fsync either way.** A killed process loses nothing with flush on; a machine that loses power can.
- **No change across two records at once.** The engine does not need one: each record is written once and stands alone. But it cannot commit a step's result together with anything of the caller's.
- **Every step is a round trip through the engine** (two `state` calls for a new activity, one per recorded activity on each replay, three per sleep, nine to complete a deferred from outside, each write followed by one flush call). While the engine is away nothing moves; a run cut off by a longer outage is replayed by the first sweep after it. A run whose journal calls keep failing is retried ten times, then marked stuck and left for a person.
- **History is never deleted** in this version. A finished execution keeps its scope.

Not in `database`, for now: the engine's database is one SQLite file shared by every worker, where one query that ran past its timeout held the write lock for ten minutes, and the worker has no savepoints. The engine's journal is a five-operation interface and a one-table SQL form is written down in the package's README, so a journal in a SQLite file the worker owns is a small step. It is designed, not built.

#### What "exactly once" honestly means here

- **A step's result is recorded once.** Every replay sees that one result.
- **A step's code runs at least once.** It runs again if the worker dies after the work and before the record, which is the gap no journal can close. An outside effect needs the outside service's help: pass it `Activity.idempotencyKey(name)`.
- **A sleep ends late, never early**, by at most the downtime plus one sweep interval.
- **An answer is recorded once.** A second completion of the same deferred is ignored.

#### What a person sees in the engine

- The author's own functions (start, answer) as invocations, with their wide events.
- `<worker>::workflow::sweep` as an invocation every 10 seconds, with how many clocks, runs and parents it handled on its wide event, and how many runs are stuck.
- Each run as a span `workflow <Name>`, with a span per activity, in the trace of whatever started or woke it.
- Each execution as a state scope: its payload, each step's result, its final result.

What is missing: **a log line written inside a workflow after the function that started it has returned goes nowhere.** The invocation's wide event has closed, and evlog drops the line. The fix belongs in `iii-effect`: one wide event per execution, which is what `defineSession` is for once it is declared ready. Activities are spans, not invocations of their own: making each one an invocation is possible (the engine would call a function of the worker for each step) and was not built, because a step's code is a closure inside the running workflow.

#### What a workflow author must know

Effect's rules, which this engine does not soften:

- **Activity names are the journal's keys.** Two activities with one name in one execution share one record; the second silently gets the first's result. In a loop, put the index in the name.
- **`Effect.retry` around an activity retries nothing**: it reads the recorded failure again. `Activity.retry` is the one that runs it again.
- **Code between steps runs on every replay.** Reading the clock or a random number there gives a different value each time.
- **Nothing ties a waiting run to the code it started on.** The handler registered under the workflow's name runs. A step added in front of a wait simply runs; a renamed step runs again; Effect warns that a changed `Activity.retry` policy can stop a replay early or repeat completed waits. Version the workflow's name (the execution id hashes the name, so a new name starts new executions) and keep the old version registered until its runs finish, or pin the code yourself.

#### Under an engine for automations

An automation is a workflow of plain steps with waits, started by an event, that a person who does not write code reads as a diagram ([CONTEXT.md](../CONTEXT.md)). Effect's workflow module can be the part of such an engine that remembers and wakes. It cannot be the whole of it.

**What Effect's workflow model gives for free:** the journal and replay by step name; durable sleeps; waits completed from outside by a token or an execution id; retries with a durable pause between attempts (`Activity.retry`); starting twice with the same key joining the first run; child workflows that wake their parent; compensation when a run fails or is interrupted (`Workflow.withCompensation`); interruption; parking a failed run for a person to resume (`SuspendOnFailure`); a key per step for outside services; schemas for the payload, the result and every step; and an in-memory engine for tests with a controllable clock. The engine underneath is one service, so code written against it does not know which engine it runs on.

**What it lacks for workflows a person reads as a diagram:**

| Missing | Why it matters there | Where it has to come from |
| --- | --- | --- |
| A graph. A workflow is code; nothing in Effect can list its steps before it runs | The picture, and laying a run over it | Whatever compiles the automation and draws it |
| Step identity that is checked. A name is a string the author picks; a clash is silent | "The code did not run the same way" has to be an error, not a wrong result | Step keys written by the compiler, used as activity names |
| Pinning a run to its code | A waiting run must finish on the version it started on | One workflow registered with Effect, each run loading its own version's script |
| A record written before a step starts | A step cut off halfway may or may not have happened. Effect records only finished steps, so it cannot tell "never started" from "cut off" | A marker step before the real one, or the layer's own step table |
| What a step was: its verb, its label, what went in | A person reads steps, not exits | The layer's own step table |
| Listing runs by automation, by status, by subject | Every page a person opens | A store that can be queried; a journal of keys cannot |
| Limits across runs: at most five at once, a hold on everything | Rules that span runs | The layer above |
| A check that code between steps is the same on replay | Replays that quietly differ | The compiler |

**Should it be the durable core under such an engine? Yes: as the part that remembers and wakes, with the layer above deciding what a step is.** Three things follow from what was measured here:

1. **Write that layer against the `WorkflowEngine` service and nothing below it.** Then the engine underneath is one line. Three exist or nearly: Effect's own cluster engine on SQL, this engine on iii's `state` (built, proven above), and this engine on a SQL journal in a file the worker owns (designed).
2. **The journal can live in iii. An engine that keeps relational records of its own should keep Effect's journal next to them.** Runs, steps, versions and waiting events want a database that can be queried, whatever Effect does. With Effect's journal in `state` beside it there are two stores, two backups, and no way to commit a step's record and Effect's record together. With both in one database file there is one. That means Effect's cluster engine on that file, or this engine over the SQL journal if the cluster machinery (shards and mailboxes in one process, a poll of storage every 10 seconds by default) costs more than about a hundred lines of journal.
3. **For a worker with no records of its own, the `state` engine is the default.** It needs nothing beside the engine, its journal is readable through `state::get`, and its sleeps end within the sweep interval, not a storage poll.

What carries over whichever engine is picked: a durable timer on iii is a record plus a sweep; an answer must be flushed before it is confirmed; and an engine restart is survived by a worker that does nothing special, provided nothing depends on one exact tick or on a call in flight.

#### Decisions owed

1. **Is "recorded once, run at least once" the guarantee to document?** Recommended: yes. The alternative, stopping to ask a person when a step was cut off, is the automations layer's "in doubt" rule and belongs there.
2. **Flush on by default?** Recommended: yes, as built. The counter-argument: it claims a private namespace per worker that iii cannot remove, and it ties a step's latency to other workers' unsaved state.
3. **Sweep every 10 seconds?** It is one invocation and one wide event per tick per workflow worker: 8,640 a day. Recommended: keep 10 seconds, and raise it for a worker whose waits are long. Clocks fire on time while the worker lives either way.
4. **Build the SQL journal?** Recommended: only if the automations build picks this engine over Effect's cluster engine.
5. **Delete history?** Not built. Recommended: a retention option that removes a finished execution's scope after a period, before any workflow runs in volume.

### 3. Scheduling

**Recommendation: three forms, each with one job. Repetition is a cron job the engine fires. A wait inside one piece of work is a workflow sleep. A retry inside one invocation stays an ordinary `Schedule`.** Do not build a general durable `Schedule`.

| You want | Use | Why |
| --- | --- | --- |
| Retry or repeat inside one invocation (`Effect.retry`, `Effect.repeat`, any `Schedule`) | Effect as it is | It dies with the invocation, and the caller sees the failure. Nothing to make durable. |
| Run something every N, or at 09:00 on weekdays | `schedule` from `iii-effect-adapters/schedule` | A served function observed on `cron::on-tick`. Each run is an invocation with a wide event and a trace; a person runs it by hand by calling it with `{}`; `engine::observers::list` shows it with its expression and fire count. |
| Wait an hour, a week, or until someone answers, then go on | `DurableClock.sleep` and `DurableDeferred` in a workflow | The deadline is a record, so a restart does not lose it (section 2). |
| Retry a piece of work for hours with backoff | A queue (`iii-effect-adapters/queue`) | The engine retries with backoff and dead-letters; the handler is an ordinary function. |

What the engine's cron is and is not, measured on 0.27.1:

- Six fields with seconds, or seven with a year (five are refused), UTC only (a `timezone` argument is refused). The adapter takes an Effect `Cron` with a time zone anyway: when the expression cannot be said exactly in UTC (a zone with daylight saving, or day-of-month combined with a weekday), it observes a wider UTC expression and skips the ticks Effect would not fire. Checked against Effect's own `Cron` over a full year for Zurich, New York, Kolkata and `13 * FRI`: no tick missing, none extra. A zoned daily job therefore shows two invocations a day, one of them skipped.
- The cron worker fires 1 to 3 ms after the scheduled second; the observing handler ran about 10 ms after it on the same host.
- **A tick that falls while the engine is down is not replayed.** The cron worker keeps nothing on disk and computes the next fire from now. A job scheduled for the moment an engine restarts itself is the one that gets skipped. What to do about it is a decision (below).
- Every observer of an expression gets every tick, and the engine starts a second run while the first is still going (up to 64 at once by default). The adapter skips a tick while a run is in progress unless told otherwise. That in-process guard is enough because the engine gives a function id exactly one host.
- The SDK registers its observers again after an engine restart without the worker doing anything.

Why not a durable `Schedule`: a `Schedule` is a step function over inputs and time held in memory. Resuming one after a restart means saving its attempt count and replaying it from there, and waking it means a timer the engine does not have (a topic subscription accepts `queue_config.delay_seconds` and ignores it, a function queue refuses the field, and a cron expression with a year fires once but lives in memory). Those two pieces together are a workflow engine, which exists. `cronForInterval` covers "every N" for the intervals a cron can express (5 seconds, 5 minutes) and refuses the rest (90 seconds, 7 hours) with a reason.

**Decision owed:** whether a job catches up on fires missed during downtime by default. It is built as an option per job, off by default. With `missed: { run: "once", scope }` a job keeps the last fire it handled in `state` and, when its worker starts and then every minute, invokes itself with `{ catchUp: true }`: if the `Cron` had fires since then that no tick can still deliver, it runs once for the latest of them, with `cron.missed` on that invocation's wide event. A daily job that lost its run to a restart runs a moment after the worker is back, or within a minute if only the engine restarted; in the live run a 20-second job's missed fire ran 3 ms after the worker started. Each fire runs at most once, because the record moves by compare-and-set, except that a hard kill of the state worker can roll the record back and run a fire twice. Recommended: keep it off by default, because a job that sends something should not fire late by surprise.

### 4. Settings and secrets

**Recommendation: `defineSettings` stays the one way to declare and read a worker's settings. A `ConfigProvider` exists only as a read-only view of the same settings, so library code that reads `Config` resolves from them. A secret is resolved by one function.**

How the two relate:

|  | `defineSettings` | `Config` through a provider over the same entry |
| --- | --- | --- |
| Who it is for | The worker's own code | Code the worker does not own: `AnthropicClient.layerConfig({ apiKey: Config.Redacted("apiKey") })`, an SQL client's `layerConfig`, any Effect library that takes a `Config` |
| Declares the setting | Yes: one Schema (a JSON Schema the engine stores), defaults | No. It only reads keys the settings schema declares |
| Validated when someone saves | Yes, by iii (`SCHEMA_INVALID`) and by the worker's decode | Inherits it: the view holds the last value the worker accepted |
| Live changes | `settings.changes` | A `Config` read in a handler sees the new value on its next `yield*`. A layer that read `Config` once when it was built keeps the old value until it is rebuilt |
| Falls back to | The schema's defaults | The provider that was there before, which is the environment |

Why not a second, independent provider (one that calls `configuration::get` for whatever key is asked): it would be a second way to declare configuration with no schema, no form and no validation, and two reload paths that can disagree. A prototype of the provider ran on an engine and followed live edits, so the mechanism is not in doubt; where it lives is.

The provider is built as `iii-effect-adapters/config`: `layer(settings)` installs it in front of the current provider. It reads only what `settings.get` holds (the last value the worker accepted, encoded back to JSON with the settings' schema), so it makes no call of its own, has no reload of its own, shows defaults, and never shows a value the worker refused. A worker provides it next to `settings.layer`. Run on an engine: `Config.Int`, `Config.String` and a nested path read from the entry; a `configuration::set` was seen by the next read; a key the settings do not declare fell back to the environment.

Secrets:

- A setting holds a reference (`secret://NAME` or `env://NAME`), never the value. `resolveSecret(ref)` in `iii-effect-adapters/secrets` calls `secrets::resolve` and returns a `Redacted`, which prints as `<redacted:secret://NAME>` in logs, wide events and JSON.
- `env://NAME` resolves from the project's `.env`, else the secrets worker's environment, on the engine's host, never the calling worker's.
- Through the provider, `Config.Redacted("apiKey")` on a field that holds a reference resolves it the same way, on every read, with no cache. A secret that does not resolve fails the read loudly; it never falls through to the environment. `Config.String` on such a field returns the plaintext too, because a provider cannot know how a key will be read: read secret fields with `Config.Redacted` only.

Three things to know about secrets on iii 0.27.1, each measured (secrets worker 0.2.2):

- **The consumers list is not a boundary between workers.** A worker that was not on a secret's list granted itself access with `secrets::access`, read the secret, and overwrote it. Every worker on the engine is trusted with every secret. Not tested with the `rbac-proxy` in front.
- **Configuration values are readable by every worker** through `configuration::get`. An entry must hold references only.
- **The SDK records a handler's input and output on its trace span**, masking by field name and by credential parameters inside URLs, not by value. A resolved secret must never be a function's return value or a call's payload.

Start-up values (`III_URL`, `OTEL_SERVICE_NAME`, `III_CONFIG_NAME`) are read from the environment while the connection is being made, before any engine-backed view can exist. `defineSettings` should refuse those names as fields.

**Decisions owed:** (1) Should `settings.layer` install the provider itself, so there is nothing to remember? Recommended: yes, once a worker uses a library that reads `Config`; until then it is one explicit layer. (2) Keep the environment as the fallback behind it? Recommended: yes. A declared setting always has its default and never reaches the fallback; only keys the settings do not declare do, and those are a library's own names. (3) Whether "every worker can read every secret" is acceptable until iii changes it: it is how iii works today; the alternative is the secrets plan's own worker.

### 5. AI

**The engine has no model access today, so the model half is designed and the tool half is built.** On the engine the workers run on, `router::models::list` returns no models, every provider reports `configured: false`, and `router::route` fails with `router/no_provider_for_model`. No credential was asked for or used.

**Tools (built, run on the engine).** `iii-effect-adapters/tools` turns iii functions into `effect/ai` tools:

- `toolkitFromContracts(...contracts)`: one `Tool` per contract. The name is the function id with `::` written as `__` (`todoist::tasks::create` becomes `todoist__tasks__create`, the mapping iii's own provider workers use); parameters, success and failure are the contract's schemas; the handler is `call(contract, params)`. A typed failure or a failed call goes back to the model as a tool result, not as a failed generation.
- `toolkitFromEngine(functionIds)`: tools for functions that have no Effect contract, built at runtime from `engine::functions::info`.
- Proven by driving both with a scripted stand-in model through `generateText({ toolkit })`: tool call, call on the engine, result, final text. No real model has called these tools.

**Model (designed).** Two routes exist, and they are not alternatives so much as layers:

| Route | What it is | Use it for |
| --- | --- | --- |
| `LanguageModel` over `router::complete` | An `effect/ai` provider whose `generateText` calls iii's `llm-router`. A prototype ran against a stand-in that answers in the router's own request and response shape | Agents written in Effect inside a worker: one path, traced as a call on the engine, tools passed by their iii id |
| `@effect/ai-openai-compat` or `@effect/ai-anthropic` pointed at a model gateway's address | Effect's own provider packages, speaking the vendor's wire format to a gateway worker on the engine that offers OpenAI- and Anthropic-shaped addresses, with the client key from `resolveSecret` | What the router cannot carry: forcing a tool call (the router has no `tool_choice`), provider-specific options, token-by-token streaming before the router's streaming is reachable |

iii's stock providers take an address as a setting, so with such a gateway both routes end at the same place and are recorded the same way. Recommended default for a worker: the router route, because it needs no address and no key in the worker.

What blocks the model half, in order: (1) a model reachable from the engine (a gateway, or a credential on the router); (2) for real streaming through `router::chat`, a way to open an iii stream pair from `iii-effect` (the router writes frames into a stream the caller opens; `iii-effect`'s service has no such call); (3) a `tool_choice` field on `llm-router`.

What not to build: an Effect `McpServer` or `McpClient` in a worker. iii's `mcp-server` already offers every function as an MCP tool and `mcp-client` registers an outside server's tools as functions, which `toolkitFromEngine` then picks up. And for an agent that must survive a restart, use iii's `harness` (`harness::send` is queue-backed and resumes), not an in-memory Effect loop; `effect/ai`'s loop lives in the worker's memory and its tool calls carry no idempotency key.

**Decisions owed:** (1) which route is the default for workers: recommended the router. (2) Whether an Effect agent may run its own loop or always hands off to `harness::send`: recommended its own loop for short, single-invocation work and the harness for anything that outlives an invocation. (3) Whether a worker may spend through `router::complete` without a budget.

### 6. Cluster

**`effect/cluster` is redundant on iii for what iii already does and has nothing to stand on for the rest. Build no adapter.**

What cluster is for: spreading entity ids over several runner processes, with shard ownership and rebalancing, a persisted mailbox per entity, and delivery with de-duplication. What iii does, measured:

- **One host per function id.** Two processes registering the same id: all 20 calls went to the first; the second was refused and stayed connected without serving it. After the first was killed, calls failed with `function_not_found`: the engine does not fail over. A second process with the same worker name is refused outright. So there is no set of runners to shard across.
- **One id at a time, in order, durably** is a queue grouped by the id. Ten deposits to one account through a FIFO queue grouped on the account, with the balance in `state`: applied in order, none lost. The same through a standard queue: lost updates (2 of 11).
- What iii lacks beside that: dropping a repeated message, a reply to whoever enqueued, delayed delivery, and leases that expire by themselves.

The four ways to combine them:

| Option | Verdict |
| --- | --- |
| Write an "entity" as a function plus a `state` scope, fed by a grouped queue | **Recommended.** Durable, retried, dead-lettered and visible in the engine. |
| Run cluster unchanged inside one worker | Works in memory (10 of 10 in order, a repeat answered from the first reply). Durable only with its SQL storage, and the engine sees none of the entity traffic. Acceptable as a library inside one worker; not a platform piece. |
| Cluster's runner-to-runner transport over iii calls | Pointless while the engine allows one instance per worker, and the engine would see opaque envelopes. |
| Cluster's storage on `state` | Does not fit: its 23 storage operations need multi-row transactions and queries by shard; `state` has one atomic step on one key. |

`ClusterWorkflowEngine` is the same answer from another side: it runs, it is Effect's most tested workflow engine, and it brings SQL storage, a poll of that storage every 10 seconds by default, and nothing visible in the engine. Section 2 says when that trade is the right one.

The strongest argument against this answer: cluster's mailbox and workflow engine are mature, and anything rebuilt on iii is younger. If a worker ever has to run as more than one instance, cluster is the only thing here that shards, and it would come with its own SQL and its own sockets beside the engine.

**Decision owed:** none now. Revisit if a worker needs more than one instance on one engine.

## Proposed changes to `iii-effect`

Made in the same change as this document, each small and additive, for the package's owner to accept or refuse:

| Change | Why |
| --- | --- |
| `state.ts` binds two more functions, `stateSet` and `stateKeys`, and `memoryState()` answers them. It also treats a stored `null` as absent in compare-and-set, as the state worker does | The adapters share the package's one binding of the state worker instead of writing a second; a key-value store needs an unconditional write and a list of keys. |
| A subpath export, `iii-effect/state` | Other packages import the state contracts without the index growing. |
| `testLayer({ onObserve })` | A test can see which observers a layer sets up (a cron job's expression, an HTTP route). `IIIWorker` is a type-only export, so a test cannot build a stand-in of its own. |
| `SecretRef` follows the secrets worker's real grammar | Names with `.` or `-` are accepted by `secrets::set` and were refused by the pattern. Measured on 0.27.1 and read in the worker's source. |

Not made, proposed:

| Change | Why |
| --- | --- |
| `defineFunction` keeps its id as a literal type | Typed clients, conversion to an `Rpc` and tool names all need it; today they need a cast. |
| `serve` hands a call's `metadata` to the handler | The rules check and any middleware will want more about a call than its payload. |
| One wide event for work that outlives its invocation | A workflow run that continues after its starting function returned has nowhere to log (section 2). `defineSession` is the intended tool once it is ready. |
| `layer` takes the metrics export interval, and includes the metrics adapter | The engine keeps 10,000 metric points for all workers; the interval is the only lever. A worker that defines no `Metric` exports nothing extra. |
| `testLayer` lets a stand-in fail with a real iii code, or answer late | Mapping `SECRET_FORBIDDEN` or a timeout can only be proven on an engine today. |
| A `Redacted` on a wide event shows as `<redacted>` | The event-safe copy stores it as `{}`. Not a leak; less clear. |
| An expected, declared failure is not logged at error level | For a function an agent calls as a tool, a declared failure is an ordinary answer. |

## What could not be verified

- **A real model.** The engine has no model access. The tools ran with a scripted model; the provider design ran against a stand-in with the router's request and response shape.
- **Power loss or a machine crash.** Only processes were killed. Neither `state` nor `queue` calls fsync.
- **The engine the workers run on, through a restart.** It was never restarted or stopped. Every kill and restart of an engine or of its `state` worker ran on a scratch engine of the same version.
- **An engine's own unattended restart as it will really happen.** What ran is a stop and a start of a scratch engine under Compose, with the worker outside Compose. A worker inside the engine's Compose project is stopped and started with it, which is the simpler case (recovery at start) and the one the kill tests cover.
- **The console.** Nothing here was looked at in the iii console; "visible" means returned by `engine::functions::info`, `engine::observers::list`, `engine::traces::tree`, `engine::logs::list`, `engine::metrics::list` or `state::get`.
- **Seven of Effect's own `WorkflowEngine` test cases.** Effect's suite for its in-memory engine can be run against this engine (`pnpm --filter iii-effect-workflow test:effect-suite`, not part of `pnpm test`, because its cases count fiber steps and can fail on a slow machine): 42 of 49 cases pass, and 7 are skipped by name where this engine differs by design (the package's README lists them). On a real engine, only the workflow in `live/order.ts` ran: one activity, a sleep, a slow activity and an answer.
- **Modules marked "Not run" in the matrix**, among them `WorkflowProxy`, `Chat.layerPersisted` on `state`, and `effect/chat` webhooks behind the engine.
- **Volume.** Nothing ran for more than minutes; the largest sets were 10,000 state keys, 2,000 workflow scopes and one million SQL rows in one query. The workflow journal with months of history, a rate limiter under real load and the metric store near its cap are untested.
- **Postgres and MySQL** behind the `database` worker. The SQL adapter is SQLite only.
- **Several copies of one worker.** iii refuses a second copy; the cron job's claim across namespaces ran, nothing else did.
- **iii after 0.27.1.** Its main branch is already 0.28; the docs index lists it.
