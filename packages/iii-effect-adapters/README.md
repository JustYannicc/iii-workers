# iii-effect-adapters

Parts of [Effect](https://effect.website) 4.2.1 that run on an iii engine: each adapter backs an Effect service or capability with an iii worker's functions, through [`iii-effect`](../iii-effect/README.md) contracts. Each adapter is its own file, its own test and its own live script, so one can be read, reviewed or removed without the others.

[docs/effect-on-iii.md](../../docs/effect-on-iii.md) is the map of what works on iii and why; [`iii-effect`](../iii-effect/README.md) is the base every adapter is written on. Checked against Effect 4.2.1 and iii 0.27.1.

## The adapters

| Effect service or capability | Import | Backed by | Guarantees | Limit |
| --- | --- | --- | --- | --- |
| `KeyValueStore`, and on it `Persistence`, `PersistedCache` | `iii-effect-adapters/key-value-store` | `state`: `get`, `set`, `delete`, `list_keys`, `compare-and-set` | `modify` loses no concurrent update to its key | `clear` and `size` are O(n) and not atomic; no TTL; a write with no answer may have landed |
| `RateLimiterStore` for `RateLimiter` | `iii-effect-adapters/rate-limiter-store` | `state`: `get`, `compare-and-set` | a limit holds across every worker on the engine whose clocks agree | not fair under contention; no adaptive limiting |
| A lock across workers (`withLock`) | `iii-effect-adapters/lock` | `state`: `compare-and-set`; `get` when a waiter gives up | one holder at a time while the lease runs | the lease is the only guarantee: no fencing, no renewal while held |
| A job on a `Cron` (`schedule`) | `iii-effect-adapters/schedule` | `cron`: observes `cron::on-tick`; `state` for `claim` and `missed` | each fire is one invocation with its own wide event; with `missed`, run once if this worker's clock is within `grace` of the engine host's | fires missed while nobody observed are lost, or run once with `missed` |
| A work queue (`defineQueue`) | `iii-effect-adapters/queue` | `queue`: `queue::define`, `engine::queue::enqueue` | journaled once enqueued (not fsynced), delivered at least once | no dedup, no delay, unordered unless `fifo` |
| A `Stream` in a payload or result | `iii-effect-adapters/stream` | the engine's streams, through the SDK | backpressure reaches the writer; an early stop cancels it, late | read once; a writer's typed failure arrives as `STREAM_ABORTED` |
| `Metric` | `iii-effect-adapters/metrics` | the SDK's OpenTelemetry meter, read with `engine::metrics::list` | every kind reaches the engine, last values included | in the engine's memory for one hour; histograms become counters |
| `SqlClient`, and on it `SqlModel`, `Migrator`, SQL `Persistence`, `PersistedQueue` | `iii-effect-adapters/sql-client` | `database`: `query`, `execute`, the transaction functions | a transaction it holds the id of is ended by commit or rollback, or else by the worker's deadline | SQLite only; no savepoints; no timeout stops a statement |
| `Config` from a worker's settings | `iii-effect-adapters/config` | the settings layer; `secrets::resolve` for references | a read sees the last setting the worker accepted | a layer that read `Config` at build keeps its first value |
| A secret as a `Redacted` (`resolveSecret`) | `iii-effect-adapters/secrets` | `secrets`: `secrets::resolve` | nothing cached, so a rotated secret is seen on the next call | the consumers list is not a boundary between workers |
| `effect/ai` `LanguageModel` (`generateText`, `generateObject`, `streamText`) | `iii-effect-adapters/language-model` | `llm-router`: `router::complete`, `router::chat` into an engine pipe | the engine picks provider, account and key; a stream is token by token | no forced tool (`tool_choice`) on a stock router; objects on a model the router cannot constrain are instructed, not constrained |
| `effect/ai` `EmbeddingModel`, `TranscriptionModel` | `iii-effect-adapters/media-models` | `llm-router`: `router::embed`, `router::transcribe` | concurrent embeddings go as one batch | no live transcription; not run with a real model |
| `effect/ai` `Tool` and `Toolkit` | `iii-effect-adapters/tools` | any function; `engine::functions::info` for engine tools | a failed call is a tool result, not a failed generation; each call asks the `ToolGate` first | the agent loop lives in memory: no durability |
| The engine's rules for an agent's calls (`ToolGate`) | `iii-effect-adapters/tool-gate` | the observers of `harness::hook::on-pre-call`, read at each call | a model's call is refused where the harness's pre-call hooks would refuse it for its own agent | advisory: the engine does not enforce it; a hold cannot wait, so it refuses |
| A provider package's client for the engine's own front door | `iii-effect-adapters/front-door` | `secrets::resolve`; the front door named in the worker's environment | the key goes only to the address the machine set, over https or loopback http | advisory: a worker that builds its own client is not stopped |
| `HttpApi` and `HttpRouter` apps | `iii-effect-adapters/http-api` | `http`: observes `http::on-request` | each request is one invocation with a wide event and a trace | no load balancing; a defect's message reaches the HTTP client |

## Adapters

Each section says **What proves it** before its iii functions. _Proven on a real engine_ names the live script and where it ran: on the engine the workers run on, or only on a throwaway engine of the same iii version (0.27.1) when the script leaves something iii cannot delete, or that engine lacks a worker it needs or does not expose one to other machines. _Proven only in tests_ is behaviour no live script reaches: lost answers, races forced by a test, clocks moved by a test, failures only a broken engine gives. _Not done_ is what the adapter does not do at all.

The examples import `reserve` (a contract), `settings` (a `defineSettings`) and `worker` (`iii-effect`'s `layer`) from a `./shop.ts` of your own, as in the [`iii-effect` README](../iii-effect/README.md).

### KeyValueStore

Effect's `KeyValueStore` on one scope of iii's `state` worker: every worker that names the same scope sees the same keys, and `state::get` reads them as written.

```ts
import { Effect, Layer, Schema } from "effect";
import { KeyValueStore, Persistence } from "effect/persistence";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

const store = keyValueStore({ scope: "shop-carts" });

export const addOne = Effect.gen(function* () {
  const kv = yield* KeyValueStore.KeyValueStore;
  yield* kv.set("cart/ada", "3");
  yield* kv.modify("cart/ada", (n) => String(Number(n) + 1)); // compare-and-set
  const carts = KeyValueStore.toSchemaStore(
    KeyValueStore.prefix(kv, "cart/"),
    Schema.NumberFromString
  );
  return yield* carts.get("ada"); // Option<number>: 4
}).pipe(Effect.provide(store));

// Persistence and PersistedCache need nothing more.
export const persistence = Persistence.layerKvs.pipe(Layer.provide(store));
```

**What it guarantees**

- Strings are stored as JSON strings, so another worker or the console reads `"3"` as written; bytes as `{"$bytes":"<base64>"}`, which counts as bytes only when `$bytes` is the object's only key. Any other structured value another worker wrote reads back as its JSON text.
- `modify` loses no update to a concurrent writer of its key: read, apply, `state::compare-and-set` against what was read, and a lost race starts again from the value that won. On an engine, 25 concurrent `modify` calls ended at 25. `f` may run more than once: keep it pure. A worker that dies mid-`modify` either landed its write or did not.
- Every engine failure is a `KeyValueStoreError` with the `CallFailed` as cause. Cost: `get`, `set` and `remove` are one call; `modify` is two, plus one per lost race, and gives up after 100.

**What it does not**

- `clear`, `clearPrefix`, `size` and `keys` list every key of the scope, and `clear` deletes one call per key (16 at a time): O(n) and not atomic, so a concurrent `set` may survive a `clear`. A key another worker set to `null` reads as absent through `get` and `has`, as the state worker treats it, but stays in `keys` and `size`.
- No TTL: state has none. `Persistence` TTLs are checked by the reader, so an expired entry nobody reads stays in state.
- No write is retried. A `set`, `remove` or `modify` that fails without an answer (`TIMEOUT`) may have been applied: sending a `set` or `remove` again is harmless, running a `modify` again applies `f` twice. A `clear` that fails there stops at that key, with the keys after it not yet deleted.
- Durability is the state worker's: on its file-based adapter a write is acknowledged before it reaches disk (flushed every 5 seconds), so a crash of the state worker can lose the last seconds. It sets no call timeout of its own. Not verified across a restart of the state worker or the engine.

**What proves it**

- Proven on a real engine: `live/key-value-store.ts`, on the engine the workers run on: set, get, `modify` (25 concurrent calls end at 25), `size`, `clear`, the keys read through plain `state::get`, and a `PersistedCache` entry read by a second process.
- Proven only in tests: a `modify` that loses a race; writes and `clear` deletes whose answer was lost; a `null` another worker stored; another worker's object with a `$bytes` field; engine failures as `KeyValueStoreError`.
- Not done: TTL; an atomic `clear`; retrying or deduplicating a write whose answer was lost.

**iii functions:** `state::get`, `state::set`, `state::delete`, `state::list_keys`, `state::compare-and-set`. **Live script:** `live/key-value-store.ts` needs the `state` worker; it uses a scope of its own, which it empties and checks is gone, and shows a `PersistedCache` entry read by a second process without a lookup.

### RateLimiterStore

Effect's `RateLimiterStore` on iii's `state` worker, so a `RateLimiter` limit holds across every worker on the engine.

```ts
import { Effect, Layer } from "effect";
import { RateLimiter } from "effect/persistence";
import { layer as limits } from "iii-effect-adapters/rate-limiter-store";

const limiter = RateLimiter.layer.pipe(
  Layer.provide(limits({ scope: "shop-limits" }))
);

// At most 30 mails a minute across every worker on the engine; waits when over.
export const sendMail = Effect.gen(function* () {
  const rl = yield* RateLimiter.RateLimiter;
  yield* rl.consume({
    algorithm: "token-bucket",
    key: "mailer",
    limit: 30,
    onExceeded: "delay",
    window: "1 minute",
  });
}).pipe(Effect.provide(limiter));
```

**What it guarantees**

- Fixed window and token bucket, with the arithmetic of Effect's memory store, in one state key per limiter key (`fixed/<key>`, `bucket/<key>`). On an engine, two processes of 25 concurrent consumes each against a limit of 30 admitted exactly 30, for both algorithms, in three runs.
- Cost: one `state::get` and one `state::compare-and-set` per consume, plus one compare-and-set per lost race. A consume that loses `maxAttempts` races (default 100; a whole number of at least 1, anything else is a defect) fails with `RateLimitStoreError` and has consumed nothing.
- Each record carries the id of the attempt that wrote it and the ids of the 32 writes before it. A compare-and-set whose answer timed out is checked with one `state::get`: a write that landed counts once, also under up to 32 other consumes' writes, and when it lands only after the read-back (a retry that meets it stops there: the consume remembers the ids it sent); one that did not land is tried again.

**What it does not**

- It is not fair and does not back off: two processes firing 25 consumes each at one key cost 16 to 18 compare-and-sets per consume, measured once on iii 0.27.1 with an instrumented copy of the store (the live script does not count them). Fine for tens of callers per key, not hundreds.
- Each state call times out after 5 seconds. A compare-and-set whose answer was lost counts twice if more than 32 other consumes wrote on top of it before the read-back or the retry that met it. If the read-back fails too, or any other call times out, the consume fails with `RateLimitStoreError`, and its write may have been applied.
- Time is each process's `Clock`, so skewed hosts shift each other's windows. Records never expire from state.
- Adaptive limiting is not implemented: `adaptiveConsume` and `adaptiveFeedback` fail. `HttpClient.withRateLimiter` calls them by default, so on this store it needs `disableAdaptiveLearning: true`.

**What proves it**

- Proven on a real engine: `live/rate-limiter-store.ts`, on the engine the workers run on: two processes of 25 concurrent consumes each against a limit of 30 admit exactly 30, fixed window and token bucket.
- Proven only in tests: a lost race; giving up after `maxAttempts`; a compare-and-set that landed but timed out, one lost under another consume's write, and one that landed only after its read-back; engine failures as `RateLimitStoreError`.
- Not done: adaptive limiting; fairness or backoff between callers; expiry of old records.

**iii functions:** `state::get`, `state::compare-and-set`. **Live script:** `live/rate-limiter-store.ts` needs the `state` worker and starts its second process itself; it deletes its keys and checks the scope is gone.

### Lock

Mutual exclusion across workers: `withLock(key, options)` runs an Effect while this worker holds a claim under `key` in a state scope.

```ts
import { Effect } from "effect";
import { withLock } from "iii-effect-adapters/lock";

const rebuildIndex = Effect.log("rebuilding the search index");

// One worker at a time across the engine. A waiter gives up after 10 s with
// LockTimeout; the holder must finish well inside the 2-minute lease.
export const nightly = rebuildIndex.pipe(
  withLock("rebuild-index", {
    scope: "shop-locks",
    lease: "2 minutes",
    timeout: "10 seconds",
  })
); // Effect<void, LockTimeout | CallFailed, IIIWorker>
```

**What it guarantees**

- A claim `{ holder, until }` is taken with `state::compare-and-set` when the key is absent or holds an expired claim, and given back by a compare-and-set from this holder's own claim to the free marker `{ holder: null, until: 0 }`, so a late holder never frees someone else's claim. On an engine, two processes contending for 2 seconds ran about 50 sections (44 to 54 across runs) with none overlapping.
- Only the wait is interruptible: a claim once made is used, then given back. Each claim and release call times out after 2 seconds. A timed-out claim counts as busy; if it had landed, the next try renews it before the section runs, and a waiter that gives up (timeout, interruption, a failed call) reads the key and gives back any claim with its id. A failed or timed-out release is logged and not retried: it may have freed the lock, else the claim expires with its lease.
- Cost: keep the function `withLock(key, options)` returns and reuse it. It remembers the key was used, so taking a free lock is one compare-and-set; the first use on a key that holds the free marker takes two. That the engine matches the stored free marker was checked with a direct `state::compare-and-set` on iii 0.27.1; the live script runs that path but cannot tell it from the slower one.

**What it does not**

- **The lease is the only guarantee.** Nothing renews a claim while the section runs, and there is no fencing token. A holder that runs past its lease loses the lock without knowing, another worker may enter while it still runs, and its release then leaves the new claim alone (logged). A worker that dies holding the lock blocks others until the lease passes.
- Expiry compares the holder's clock, written into `until`, with the waiter's: clock skew shortens or lengthens the lease.
- Waiters poll every `poll` (default 50 ms, jittered by half either way) and it is not fair. `timeout` is checked between tries, so it may overshoot by one poll; without it a waiter waits for ever.
- A released lock leaves its key holding the free marker: delete the key when the lock is retired.

**What proves it**

- Proven on a real engine: `live/lock.ts`, on the engine the workers run on: two processes contending for 2 seconds, no two sections overlapping.
- Proven only in tests: a claim expiring and its late holder leaving the new claim alone; lost answers on a claim, a takeover, a renewal, a release and a give-back; interleaved state calls; an interrupted or timed-out waiter leaving no claim; the two-call and one-call acquisitions.
- Not done: fairness; fencing tokens; renewing a claim while the section runs; any protection against clock skew.

**iii functions:** `state::compare-and-set`; `state::get` when a waiter gives up. **Live script:** `live/lock.ts` needs the `state` worker and starts its second process itself; it deletes its key and checks the scope is gone.

### Schedule

A job the engine runs on a cron: `schedule(options, run)` serves a function `id` that observes `cron::on-tick`, so each fire is one invocation with its own wide event and trace, and calling the function with `{}` runs the job now.

```ts
import { Effect, Layer, Result } from "effect";
import { runMain } from "iii-effect";
import { cronForInterval, schedule } from "iii-effect-adapters/schedule";

import { worker } from "./shop.ts";

// Every 5 minutes; `pnpm call shop::sweep '{}'` runs it now.
const sweep = schedule(
  {
    id: "shop::sweep",
    cron: Result.getOrThrow(cronForInterval("5 minutes")),
    description: "Releases stale reservations.",
    // Fires nobody observed (worker, cron worker or engine down): run once.
    missed: { run: "once", scope: "shop-jobs" },
  },
  ({ missed, scheduled }) =>
    Effect.log(`sweep for ${scheduled.toISOString()}, catch-up: ${missed}`)
);

runMain(sweep.layer.pipe(Layer.provide(worker)));
```

**What it guarantees**

- `cron` is an Effect `Cron` or a 5- or 6-field string, in UTC unless the `Cron` has a zone. A UTC `Cron` that does not restrict both day-of-month and weekday converts exactly; anything else observes a wider UTC expression and checks each tick with Effect's `Cron.next`, so DST behaves as in Effect (`job.conversion` says which). On an engine, a job every 2 seconds ran 1 to 3 ms after its scheduled time.
- The wide event carries `cron.expression`, `cron.scheduled`, `cron.actual`, `cron.manual`, and `cron.skipped` with the reason. `overlap`: `"skip"` (default) skips a fire while the last run runs, `"allow"` runs both, `"queue"` has the engine hold fires and run them back to back.
- One observer per job, id `<id>@cron::on-tick`: a second copy under another worker name fails to start (`OBSERVER_ID_CONFLICT`), a restart under the same name takes the observer over at once, and a tick for a scheduled time already seen is skipped.
- `missed: { run: "once", scope, key?, every?, grace? }` keeps the last fire handled in state, moved by compare-and-set before each run. A fire of the `Cron` after the recorded one is missed once no tick can still come for it: it is older than `grace` (5 s), or older than the moment the observer became active. The job then runs once, with `missed: true` and the latest missed fire, as an invocation of its own function with `{ catchUp: true }`: when the layer starts, on a check every `every` (1 minute), and before a tick that finds fires missed before it. A tick a catch-up already ran is skipped, so the catch-up and the tick do not both run it. In `"skip"` mode a missed fire that meets a running run waits for it and then runs (a tick that takes the freed gate first runs before it), whether a check or a tick found it; only one waits, moved to the latest fire claimed meanwhile, so checks made during a long run add one catch-up, not one each. On an engine, a job whose worker was down across a fire caught it up as soon as the worker was back.
- `claim: { scope }` lets one copy in each namespace race for a fire with `state::compare-and-set`; only the winner runs. `claim` and `missed` may not share a slot, `missed.every` must be positive and `missed.grace` not negative: `schedule` throws otherwise.
- `cronForInterval` turns "every N" into cron when N divides a minute, an hour or a day, and fails with `IntervalNotExpressible` and the reason otherwise (90 s, 7 h).

**What it does not**

- Without `missed`, fires missed while the worker, the cron worker or the engine was down are lost. With it they run once, not once each, and the very first fire has nothing to compare with. When state cannot be reached the fire runs without catching up (`cron.missed_error`); a failed check is logged at debug and tried the next round.
- A write to the job's record whose answer was lost is read back once. A claim is recognised by its id, also when it lands after that read, so it counts as won and the fire runs once. The missed-fire record holds only a time, so in rare cases a lost or late answer runs a fire twice or not at all: another run recording the same fire at that moment is taken for this one and the fire runs twice, and a record that lands after its read-back is taken for another run's, so the fires it covered do not run. If the read-back fails too, a claim fails the fire; if another copy claimed a later fire before the read-back, this copy takes the fire as lost and it does not run.
- The missed-fire check compares this worker's clock with the times the cron worker sends: a worker whose clock runs more than `grace` ahead of the engine host's claims fires still to come, runs the latest early as a catch-up, and their ticks then skip as already handled (measured once on a test clock 30 s ahead: 24 per-second fires became one run; no kept test covers it). Keep the clocks in sync, or raise `grace` above the skew.
- The record is written before the run, so a crash during it does not run it again, and a catch-up still waiting for a run when the worker shuts down is lost; but the state worker saves every 5 seconds, so a hard kill of the state worker can roll the record back and run a fire twice.
- `overlap: "queue"` lets lag grow without bound: a 3 s job every 2 s started 1, 2, 3 s late, until the observer's queue (1024) drops fires as `OVERFLOW`.
- A new worker name within about 30 seconds of a crash fails to start. The duplicate-tick guard is per process and remembers 64 ticks.
- A zoned or both-days job runs an invocation for every tick of its superset: a daily America/Chicago job gets 730 ticks a year for 365 runs. Zone offsets are sampled for 24 months at start, so new zone rules need a restart. Inside a daylight-saving gap that does not end on the hour (Lord Howe, Chatham) or a skipped calendar day (Apia, 2011), a job due in or just after the gap can differ from Effect's own `Cron` by a fire or two: five of 3,200 random crons in a year-long comparison.

**What proves it**

- Proven on a real engine: `live/schedule.ts`, on the engine the workers run on: a job every 2 seconds runs from cron and by hand, ignores a repeated tick, refuses a stray copy, and catches up once after its worker was stopped; a job whose worker was down across a fire catches it up when the worker is back.
- Proven only in tests: `claim` between two copies; lost answers on a claim, on the record at a tick and at a check; a claim that lands after its read-back; a claim or record write that timed out without landing; a catch-up by the minute check while the worker stayed connected (an engine restart with the worker connected was never run); `every` and `grace` refused; DST and zone behaviour (compared with Effect's `Cron` over a year); a tick while the last run runs; a state worker away; an unreadable record; the grace and observer-start rules.
- Not done: running each missed fire (a catch-up runs once for all of them); a record of fires kept by the engine; durability of the record beyond the state worker's 5-second flush.

**iii functions:** observes `cron::on-tick` with `args: { expression }`; `state::compare-and-set` with `claim`; `state::get` and `state::compare-and-set` with `missed`, and its own function for each check. **Live script:** `live/schedule.ts` needs the `cron` and `state` workers; it stops and restarts its workers to show a catch-up at a tick and at start, removes its state keys, and checks no observer or function is left.

### Queue

A work queue on iii's named function queues: `defineQueue` returns `.enqueue(message)`, `.consume(handler)` (a Layer that defines the queue and serves its function) and `.define`.

```ts
import { Effect, Layer, Schema } from "effect";
import { runMain } from "iii-effect";
import { defineQueue } from "iii-effect-adapters/queue";

import { worker } from "./shop.ts";

// Producer and consumer share this value: a definition is replaced whole.
export const shipments = defineQueue({
  name: "shop-shipments",
  id: "shop::ship",
  description: "Ships one order.",
  payload: Schema.Struct({ order: Schema.String }),
  config: { max_retries: 5, backoff_ms: 2000, concurrency: 4 },
});

// A producer, anywhere with an IIIWorker: the receipt id once it is stored.
export const ship = (order: string) => shipments.enqueue({ order });

const consumer = shipments.consume(({ order }) => Effect.log(`ship ${order}`));
runMain(consumer.pipe(Layer.provide(worker)));
```

`config` is `queue::define`'s own: `max_retries`, `backoff_ms`, `concurrency`, `timeout_ms`, `type` (`standard` or `fifo`), `message_group_field`, `redeliver_on_engine_restart`; an unset field takes the queue worker's default (3, 1000 ms, 10, 30 minutes, `standard`).

**What it guarantees**

- Once `enqueue` succeeds the queue worker has journaled the message, and inside a span its delivery joins the producer's trace. Delivery is at least once.
- A message enqueued while no consumer runs is held until one registers, without spending retries: on an engine, 20 messages enqueued before the consumer started were each handled once.
- A handler failure is a retry after `backoff_ms * 2^(n-1)`. After `max_retries` retries the message goes to the dead-letter queue, to be read (`engine::queue::dlq_messages`), redriven (`iii::queue::redrive`) or discarded (`iii::queue::discard_message`).
- `fifo` orders deliveries per value of `message_group_field` and retries in place.

**What it does not**

- After a crash of the consumer or the queue worker, or a delivery past `timeout_ms`, a message runs again, possibly while the first run still runs: handlers must be idempotent. An invocation cut by an engine restart counts as a failed attempt unless `redeliver_on_engine_restart` is set.
- Nothing retries `enqueue`: one that fails without an answer (`TIMEOUT`) may have been stored, and enqueueing it again can deliver it twice (each `enqueue` sends a new receipt id, and the queue worker does not drop a repeated one). A failed `define` may have been applied; sending the same config again is harmless.
- No delayed delivery, no dedup key; `standard` queues are unordered. The dead-letter queue keeps the payload but not the error.
- The journal is not fsynced: a crash of the queue worker keeps a message, a power loss may not.
- `define` replaces the whole definition for everyone: another config from any worker wins until the next define, and `consume` defines on every start. A definition cannot be deleted, and `define` must run before the first `enqueue` ever, which otherwise fails.
- The engine may add `_caller_worker_id` to an object payload; a `Schema.Struct` drops it, a schema that refuses extra keys would fail.

**What proves it**

- Proven on a real engine: `live/queue.ts`, only on a throwaway engine of the same version, since it leaves a queue definition: 20 messages enqueued before any consumer are each handled once it starts, and an always-failing one is retried, dead-lettered and discarded.
- Proven only in tests: an `enqueue` or `define` whose answer was lost; encoding and decoding through the contract's schema.
- Not done: dedup; delayed delivery; deleting a queue definition; an fsynced journal.

**iii functions:** `queue::define`, `engine::queue::enqueue`; the `queue` worker calls the consumer. **Live script:** `live/queue.ts` needs the `queue` worker and leaves the queue definition `signalbox-live-queue` (every run reuses it), so it exits 2 unless `III_LIVE_ALLOW_RESIDUE=1`. Run one copy at a time.

### Stream

An Effect `Stream` across the engine, as an iii stream in a call's payload or result: one JSON value per line, each encoded with its schema.

```ts
import { Effect, Schema, Stream } from "effect";
import { call, defineFunction, implement } from "iii-effect";
import * as IIIStreams from "iii-effect-adapters/stream";

const options = { schema: Schema.Struct({ at: Schema.Date, n: Schema.Int }) };
const readings = defineFunction({
  id: "shop::readings",
  description: "Streams every reading.",
  input: Schema.Struct({}),
  output: Schema.Struct({ readings: IIIStreams.IIIStream }),
});
// The writer: its stream is read after this handler has returned.
const all = Stream.make({ at: new Date(), n: 7 });
export const readingsLive = implement(readings, () =>
  Effect.map(IIIStreams.toIIIStream(all, options), (s) => ({ readings: s }))
);
// The reader: ten values, then it cancels the stream, which stops the writer.
export const firstTen = Effect.flatMap(call(readings, {}), ({ readings: s }) =>
  IIIStreams.fromIIIStream(s, options).pipe(Stream.take(10), Stream.runCollect)
);
```

**What it guarantees**

- `IIIStream` is the schema of a contract field that holds a stream: `iii-effect` passes it untouched and the SDK swaps it for a stream ref. On an engine, 1,000 values with dates crossed typed, as a result and as a payload.
- Backpressure: the source is pulled as the engine takes values. A reader that stops cancels the iii stream, which closes the writer's Effect stream and runs its finalizers (with a success exit, not an interruption).
- A line that does not decode fails the reader with `StreamFailed{ code: "invalid_value" }` after the values before it; the stream ends there, nothing is skipped.

**What it does not**

- A stop reaches the writer late. It pulls a whole chunk of the source at a time (4,096 values for `Stream.range`), plus what the engine's and the sockets' buffers hold (MiBs): all of 100,000 small values were written before a reader that took 10 left; with 16 KiB values, 145.
- Failures do not keep their type: a failing or dying writer aborts the stream, and the reader sees `StreamFailed{STREAM_ABORTED}` after the values already sent.
- The handler's invocation, scope and wide event end when it returns its stream: acquire what the stream needs inside the stream. The stream's progress and failure are on no wide event.
- A stream is read once: running the reader again, or a retry, fails with `StreamFailed{STREAM_IN_USE}`. It is aborted when its worker dies and does not survive an engine restart. A line is buffered whole, so values must not be huge.

**What proves it**

- Proven on a real engine: `live/stream.ts`, on the engine the workers run on: 1,000 typed values as a result and as a payload, a reader that stops after 10 of 100,000, and a failing writer seen as `STREAM_ABORTED`.
- Proven only in tests: lines split across chunks and inside a character; an empty stream and a last line without a newline; a value that does not decode; reading a stream twice.
- Not done: typed failures across the stream; resuming a stream after a worker or engine restart; values larger than what one line can buffer.

**iii functions:** none; the engine's stream channels, through the SDK's `InputStream`. **Live script:** `live/stream.ts` runs a producer and a reader worker in one process; nothing outlives them.

### Metrics

`layer()` sends Effect's `Metric`s to the engine: at each SDK export it reads Effect's metric registry into the SDK's OpenTelemetry meter, so the points land in `engine::metrics::list`.

```ts
import { Effect, Layer, Metric } from "effect";
import { implement, runMain, serve } from "iii-effect";
import * as Metrics from "iii-effect-adapters/metrics";

import { reserve, worker } from "./shop.ts";

const reservations = Metric.counter("shop_reservations", { incremental: true });

const reserveLive = implement(reserve, ({ sku }) =>
  Metric.update(Metric.withAttributes(reservations, { sku }), 1).pipe(
    Effect.as({ reservation: `r-${sku}` })
  )
);

runMain(
  Layer.mergeAll(serve(reserveLive), Metrics.layer()).pipe(
    Layer.provide(worker)
  )
);
// pnpm call engine::metrics::list '{"metric_name":"shop_reservations"}'
```

**What it guarantees**

- A counter arrives as a counter (up-down when not `incremental`), a gauge as a gauge, a frequency as a counter with one point per `key`. A histogram or timer arrives as counters `<name>.count`, `<name>.sum` and `<name>.bucket` per cumulative `le`, always with a `+Inf` bucket; a summary as a gauge per `quantile` plus `.count` and `.sum`. Effect's fiber metrics come too when `Metric.enableRuntimeMetricsLayer` is provided.
- Attributes from the metric's options, `Metric.withAttributes` and `Metric.CurrentMetricAttributes` become the point's. New names are found every second (`discoverEvery`); values are read at each export, every 60 seconds.
- On stop, the SDK's shutdown exports the last values: on an engine, a gauge set just before the worker stopped arrived. A worker that uses no `Metric` pays nothing.

**What it does not**

- **Not durable.** The engine keeps metrics in memory: one entry per name per export, at most 10,000 entries across all workers, for one hour, gone when it restarts. A worker that dies loses what it has not exported.
- The last value is stored twice (the SDK collects on flush and again on shutdown), and the shutdown has 3 seconds before the process exits.
- Histograms reach the engine as counters, so its histogram rollups and alerts do not apply. A name another kind already took (a gauge `x.count` beside a histogram `x`) is not sent; one warning is logged. A metric removed with `Metric.remove` keeps its last value until the process ends.
- With `OTEL_ENABLED=false` or `OTEL_METRICS_ENABLED=false` nothing is exported. Provide the layer once per process: a second copy costs a second read per export, though it does not double a value.

**What proves it**

- Proven on a real engine: `live/metrics.ts`, on the engine the workers run on (it leaves points in memory for an hour): one metric of each kind with its attributes, Effect's fiber metrics, and a value set just before the worker stopped.
- Proven only in tests: a histogram without an `Infinity` boundary; a name another kind took; a metric first used after the layer was built; one instrument per name; the layer with OpenTelemetry off.
- Not done: histograms as histograms; durable metrics; removing a metric's last value.

**iii functions:** none directly; the SDK's exporter, and `engine::metrics::list` to read them back. **Live script:** `live/metrics.ts` turns OpenTelemetry on for its own worker whatever `OTEL_ENABLED` says, and leaves about 40 metric points in the engine's memory for an hour (iii cannot delete them), so it exits 1 unless `III_LIVE_ALLOW_RESIDUE=1`.

### SqlClient

Effect's `SqlClient` on iii's `database` worker: each statement is one engine call, so `SqlModel`, `SqlSchema`, `Migrator`, `PersistedQueue.layerStoreSql` and `Persistence.layerBackingSql` keep their data in the engine's database.

```ts
import { Effect, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";

const Person = Schema.Struct({ id: Schema.Int, name: Schema.String });

export const findAda = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS people (id INTEGER PRIMARY KEY, name TEXT)`;
  const insert = sql`INSERT INTO people ${sql.insert({ name: "ada" })}`;
  yield* sql.withTransaction(insert);
  return yield* SqlSchema.findAll({
    Request: Schema.String,
    Result: Person,
    execute: (name) => sql`SELECT id, name FROM people WHERE name = ${name}`,
  })("ada");
});

// Needs IIIWorker: provide the worker's layer below it.
export const Sql = sqlClient({ statementTimeout: "10 seconds" });
```

Options: `connection` (the worker's `db`; omitted, its sole connection or `primary`), `maxRows`, `statementTimeout`, `transactionTimeout` (30 seconds unless set, at most 5 minutes), `nested` (`"fail"` or `"join"`), `transformQueryNames`, `transformResultNames`.

**What it guarantees**

- Reads (`SELECT`, `WITH … SELECT`, `VALUES`, `EXPLAIN`, `PRAGMA`) go to `database::query`, everything else to `database::execute`; a read the worker refuses as a write is refused before it runs and sent again to `execute`.
- `withTransaction` is one worker transaction (`BEGIN IMMEDIATE`), ended by commit on success and rollback on failure and on interruption; a rollback that fails is sent once more when the transaction's scope closes, and a transaction nothing ended rolls back at the worker's deadline. On an engine, the write after an interrupted transaction took 1 ms. This client's transactions take turns.
- Errors are `SqlError`s with Effect's reasons (`UniqueViolation`, `LockTimeoutError`, `SqlSyntaxError`, `StatementTimeoutError`, `ConnectionError`, …), the `CallFailed` as cause. A plain write or a commit whose call got no answer fails with an `UnknownError` saying it may have been applied, which Effect does not mark retryable: read the data back and check before running it again.
- `BLOB` columns come back as `Uint8Array`, columns declared `JSON` parsed. A `bigint` within 2^53 is sent as a number, a larger one as decimal text; `maxRows` fails a read that would return more rows instead of cutting it. A 10,000-row select was read and decoded in about 20 ms.

**What it does not**

- **SQLite only**, though the worker also speaks Postgres and MySQL. **No savepoints:** `nested: "fail"` (default) fails an inner `withTransaction`; with `"join"` a failed inner level rolls back the whole transaction, even when the outer level catches the failure.
- **No timeout stops a statement.** `statementTimeout` fails the call here (a read with `StatementTimeoutError`, a write outside a transaction with `UnknownError`), but on SQLite the statement goes on in the worker and holds the write lock, so every writer on that database waits.
- No cursor: a select arrives as one message, and `.stream` replays it from memory. Integers above 2^53 lose precision on read. Rows arrive as objects, so `.values` fails where columns share a name or a write returns more than one column. `Uint8Array` parameters are stored as base64 text, not as a BLOB.
- `reserve` is not one session: temporary tables and `last_insert_rowid()` do not carry over, and a `PRAGMA` stays on whichever pooled connection ran it. `sql.batch` outside a transaction is not atomic.
- Only this client's transactions wait for each other. While one is open, plain writes, this client's included, and other clients wait at most SQLite's 5-second busy timeout, then fail with `LockTimeoutError`. `BeginTransaction` is ignored: every transaction is IMMEDIATE. A worker that dies mid-transaction holds the lock until its deadline; if the database worker dies, a commit in flight has an unknown outcome. Error mapping reads the worker's text.
- **A begin whose answer was lost leaves a transaction nobody can end.** Its id came only in that answer, and the worker neither lists open transactions nor takes an id from the caller. It holds SQLite's write lock until its deadline (`transactionTimeout`, 30 seconds unless set), and every write on that database fails with `LockTimeoutError` until then. The begin fails with `StatementTimeoutError`, which Effect marks retryable; a retry succeeds once the deadline passed.

**What proves it**

- Proven on a real engine: `live/sql-client.ts`, only on a throwaway engine of the same version, since the engine the workers run on has no `database` worker: typed reads and writes, a `UniqueViolation`, commit, rollback, an interrupted transaction, `Migrator`, `PersistedQueue` with a redelivery, and a 10,000-row read.
- Proven only in tests: every lost answer (a plain write, a statement in a transaction, a commit, a begin) and a failed rollback; `statementTimeout` on a statement that hangs; `nested: "join"`; `.values` column order; `SqlModel`, `SqlSchema` and `Persistence.layerBackingSql` on the `node:sqlite` stand-in.
- Not done: Postgres and MySQL; savepoints; a cursor for large results; stopping a statement in the worker; closing a transaction whose begin answer was lost.

**iii functions:** `database::query`, `database::execute`, `database::beginTransaction`, `database::transactionQuery`, `database::transactionExecute`, `database::commitTransaction`, `database::rollbackTransaction`. **Live script:** `live/sql-client.ts` needs a `database` worker and exits 2 without one. It drops its tables; on a database that has no `sqlite_sequence` table it would leave an empty one, so there it exits 2 unless `III_LIVE_ALLOW_RESIDUE=1`.

### Config

`layer(settings)` lets plain Effect `Config` read a worker's settings, so code that takes a `Config`, your own or a library's, resolves from the configuration entry `defineSettings` declares.

```ts
import { Config, Effect, Layer } from "effect";
import { implement, runMain, serve } from "iii-effect";
import * as ConfigView from "iii-effect-adapters/config";

import { reserve, settings, worker } from "./shop.ts";

const reserveLive = implement(
  reserve,
  ({ sku }) =>
    Effect.gen(function* () {
      const holdMinutes = yield* Config.Int("holdMinutes");
      const host = yield* Config.String("host").pipe(Config.nested("db"));
      const apiKey = yield* Config.Redacted("apiKey"); // the secret, resolved
      yield* Effect.log(`hold ${holdMinutes} min on ${host}`, apiKey);
      return { reservation: `r-${sku}` };
    }).pipe(Effect.orDie) // a setting that does not read is a defect here
);

const view = Layer.provide(ConfigView.layer(settings), settings.layer);
runMain(serve(reserveLive).pipe(Layer.provide(view), Layer.provide(worker)));
```

**What it guarantees**

- It reads only `settings.get`: the last value the worker accepted, defaults filled in, never a refused one. On an engine, the next read after a `configuration::set` saw the new value. A key the settings do not declare falls through to the environment under the name it was read by, and so does a declared key whose value is `null` or an optional field left unset.
- A field declared as `SecretRef` is resolved through `resolveSecret` on every read, so `Config.Redacted("apiKey")` yields the secret. Recognised through `annotate`, defaults, further checks, a brand, `optionalKey`, a union with `null` or literals (`NullOr`), nested structs, the items of arrays and tuples, and the values of a `Record` (`Record(String, SecretRef)`). A path where another union member allows plain text (`SecretRef | String`, or `{ kind: "text", value: String }` beside `{ kind: "secret", value: SecretRef }`) is not resolved, whichever member the value is. One that does not resolve fails the read with a `SourceError` naming the reference and the code; `Config.withDefault` does not hide it.

**What it does not**

- **It does not make layers live.** A layer that read `Config` when it was built (the `layerConfig` of `@effect/ai-*` providers, `effect/sql` clients) keeps that value until it is rebuilt from `settings.changes` or the worker restarts.
- Only declared `SecretRef` fields are resolved: a `Schema.String` field, a `Schema.Class`, a suspended schema, a value transformed into a reference, a `SecretRef` from another copy of `iii-effect`, or a path where another union member allows plain text comes back as written, even when it looks like `secret://…`.
- It does not protect secret fields from `Config.String`, which returns the plaintext. Read them with `Config.Redacted`.
- It does not change the start-up values (`III_URL`, `OTEL_SERVICE_NAME`, `III_CONFIG_NAME`) and does not write. Nothing is cached: each read of a reference is one `secrets::resolve` call.
- Any worker can read any configuration entry: a setting must hold a reference, never a secret.

**What proves it**

- Proven on a real engine: `live/config.ts`, only on a throwaway engine of the same version, since it leaves a configuration entry: reads from the worker's entry, a change seen by the next read, a secret through `Config.Redacted`, and the environment fallback.
- Proven only in tests: a secret that does not resolve; every place a `SecretRef` field is recognised; the union rule above; a look-alike string left as written; nothing printed, logged or put on a wide event shows the secret.
- Not done: rebuilding layers that read `Config` at build; caching resolved secrets.

**iii functions:** `secrets::resolve`, once per read of a reference; the settings come from `settings.layer` (`configuration::ensure`, `configuration::get`, `configuration::on-updated`). **Live script:** `live/config.ts` needs the `configuration` and `secrets` workers. It deletes its secret but leaves the configuration entry `signalbox-live-config` (iii has no `configuration::delete`), so it exits 2 unless `III_LIVE_ALLOW_RESIDUE=1`.

### Secrets

`resolveSecret(ref)` reads a secret held by iii's `secrets` worker as an Effect `Redacted`: settings hold a reference (`secret://NAME` or `env://NAME`), never the value.

```ts
import { Effect, Redacted } from "effect";
import { resolveSecret } from "iii-effect-adapters/secrets";

import { settings } from "./shop.ts";

export const authorization = Effect.gen(function* () {
  // A setting holds the reference, such as "secret://SHOP_API_KEY".
  const { apiKey } = yield* settings.get;
  // A Redacted: prints and serializes as <redacted:secret://SHOP_API_KEY>.
  const key = yield* resolveSecret(apiKey);
  // Unwrap only where the value is used; never return it from a handler.
  return { authorization: `Bearer ${Redacted.value(key)}` };
});
```

**What it guarantees**

- One `secrets::resolve` call per use, made as this worker, which must be among the secret's consumers. Nothing is cached, so a rotated or revoked secret is seen on the next call (a revoked one was shown on an engine; rotation follows from the code and was not run).
- A malformed reference (a bare `NAME`, surrounding whitespace) fails with `INVALID_REFERENCE` without a call. Failures are `SecretUnavailable { code, message, ref? }` with the secrets worker's code (`SECRET_FORBIDDEN`, `SECRET_NOT_FOUND`, …) or the engine's, never the value.

**What it does not**

- **The consumers list is not a boundary between workers.** Any worker on the engine can add itself with `secrets::access` and then resolve the secret (measured on iii 0.27.1).
- `env://NAME` is the secrets worker's environment, never this worker's `process.env`: a variable set only here resolves to `SECRET_NOT_FOUND`.
- **Never return a resolved value from a handler or send it in a payload:** the SDK records a handler's input and output on its trace span, masked by field name only. A `Redacted` is safe there; `Redacted.value(...)` is not.
- `Redacted` only governs formatting: the plaintext is an ordinary string in memory while it lives. Each use is an engine round trip, and fails while the secrets worker or the engine is down.

**What proves it**

- Proven on a real engine: `live/secrets.ts`, on the engine the workers run on: a throwaway secret stored, granted, resolved, and refused when unknown or not granted.
- Proven only in tests: a missing secrets worker; a malformed reference; a malformed answer kept out of the error; printing, logging and serializing never showing the value.
- Not done: a boundary between workers; caching.

**iii functions:** `secrets::resolve`. **Live script:** `live/secrets.ts` needs the `secrets` worker; it stores, grants, revokes and deletes a throwaway secret, and leaves nothing.

### LanguageModel

`effect/ai`'s `LanguageModel` on iii's `llm-router`. A worker names a model; the router picks the provider, the account and the key, so a worker holds no credential and every turn is a call on the engine, in its trace. Effect 4.2.1 marks `effect/ai` unstable, and this module follows it.

```ts
import { Effect } from "effect";
import { LanguageModel } from "effect/ai";
import * as IiiLanguageModel from "iii-effect-adapters/language-model";

import { settings } from "./shop.ts"; // a defineSettings with `model`

export const describe = Effect.gen(function* () {
  const { model } = yield* settings.get;
  return yield* LanguageModel.generateText({
    prompt: "One line on sku-1.",
  }).pipe(Effect.provide(IiiLanguageModel.layer({ model })));
}); // needs IIIWorker
```

`layer(options)` takes `model` (an id from `router::models::list`) and, optionally, `provider`, `maxOutputTokens`, `thinkingLevel` (`off` to `xhigh`), `retryMax` (the router's retries; `0` when an `ExecutionPlan` or `Effect.retry` retries instead), `sessionId` and `providerOptions` (per provider id, as the router forwards them). A conversation keeps one id for all its turns: wrap each turn in `withConversation(id)` (a `Stream`: `Stream.provideService(Conversation, id)`), and the router gets it as `session_id`, which keeps the conversation on one account and one provider cache behind a balancing front door. `sessionId` is the same for a layer that serves one conversation; `withConversation` wins. `model(name, options)` is the same as an `effect/ai` `Model`, for `ExecutionPlan` fallbacks across models.

**What it guarantees**

- `generateText` and `generateObject` are one `router::complete` call each, aborted with `router::abort` when the caller stops waiting; `streamText` is one `router::chat` call writing into an engine pipe this worker opens (`engine::channels::create`), read frame by frame: text, reasoning and tool-call deltas arrive as the model produces them. A reader that stops early cancels the pipe and calls `router::abort`, so the model stops spending.
- Reasoning keeps the provider's signature (and a redacted block its payload) in `metadata.iii`, and sends it back with the next turn, so a Claude tool loop with thinking on keeps its signed thinking.
- Tools go to the router named by their function id (`a__b` becomes `a::b`) and come back as the tool's name, the codec iii's providers use. A tool call runs through the toolkit's handlers; with this package's toolkits, after the `ToolGate`.
- `generateObject`: on a model whose catalog entry says `supports_structured_output`, the schema goes as `response_format` and the provider constrains the output. On one that does not (every Claude model on a stock `provider-anthropic`, which the router refuses with `router/structured_output_unsupported`), the schema goes into the system prompt and a code fence around the answer is taken off before decoding. Either way the answer is decoded with the schema, and one that does not match fails the generation. The JSON Schema is Effect's OpenAI-strict form, which both paths accept.
- The router's failures are `AiError` reasons a caller can branch and retry on: `RateLimitError` (retryable), `QuotaExhaustedError` (an account's usage limit, with `resetAt`), `AuthenticationError`, `InternalProviderError` (transient), `InvalidRequestError` (a refused request, an unknown model, a context overflow, and an engine with no `llm-router`, which is a configuration error and not retried), `NetworkError` for a call the engine could not make.
- A provider that refuses or filters its answer (Anthropic's `refusal`, OpenAI's `content_filter`, which the router reports as an ordinary end) finishes with `content-filter`. A tool call the provider gave no id is named by its place in the answer, so two calls of one function keep their own results.
- The finish part carries the router's `provider`, `model`, `costUsd` and `warnings` as `metadata.iii`; `gen_ai.response.model` and `gen_ai.provider.name` are on the generation's span.

**What it does not**

- **No forced tool on a stock router.** `toolChoice: "required"` or `{ tool }` fails with `InvalidRequestError`; `"none"` leaves the tools out; `oneOf` narrows them. A router whose `router::complete` request schema has `tool_choice` gets the choice sent, read once per layer.
- Usage is as the router reports it: `inputTokens.total` is its `input`, cache reads and writes beside it, `uncached` unset.
- Images only, as bytes: a URL or another file type fails with `InvalidUserInputError`. No incremental prompts (`previousResponseId`): each turn sends the whole prompt.
- Capabilities (structured output, `tool_choice`) are read once per layer and kept: a catalog change reaches the next layer.
- No request priority: the router has no field to carry one.
- **A retry or a fallback can run tool calls again.** An `ExecutionPlan` or `Effect.retry` around a generation reruns the whole generation, its tool calls included, and a toolkit's calls carry no idempotency key. Put retries only around generations whose tools are safe to repeat, or retry inside the tool.
- **The engine's traces keep the prompts.** `llm-router` records `router::complete`'s and `router::chat`'s input and output in the trace, as every function's: on the engine the workers run on, a marker sent in a prompt was in the `execute router::complete` span. `III_DISABLE_TRACE_PAYLOADS` in a worker stops only its own functions' payloads; the router's stop only where it is set on `llm-router`'s process. A worker that sends a person's content to a model turns its own off with `iii-effect/private` and says in its README that the router's traces hold what it sends.

**What proves it**

- Proven on a real engine: `live/language-model.ts`, on the engine the workers run on, with a small model of each of two provider families (through `provider-anthropic` and `provider-openai`): text, an object (instructed on the first, constrained on the second), a stream of 8 and 59 deltas, and a tool call that ran an iii function of the script under the engine's pre-call hooks; then an `ExecutionPlan` falling back from a model the router does not know.
- Proven only in tests: a reader that stops a stream early cancelling the pipe and aborting the turn once; a missing `llm-router` as a non-retryable `InvalidRequestError`; a refusal or a content filter finishing with `content-filter`; id-less calls of one function kept apart; the messages and options sent, a conversation's `session_id` on each of its turns; signed and redacted thinking sent back with the next turn under the provider that wrote it; an interrupted or timed-out `generateText` aborting its turn; a router refusing a streamed turn, which ends the stream with the router's reason and aborts the turn; a failed capability lookup asked again on the next generation; tool calls, reasoning, usage and metadata read back; both structured-output paths and the fence; `tool_choice` refused, sent and left out; the router's failures as `AiError` reasons; a stream's frames mapped to parts and its error frame failing the stream.
- Not done: a forced tool call; a stream interrupted by its reader on a real engine (the `router::abort` path).

**iii functions:** `router::complete`, `router::chat`, `router::abort`, `engine::channels::create`, `router::route` and `router::models::get` (once per layer), `engine::functions::info` (once per layer). **Live script:** `live/language-model.ts <model>...` spends about six short turns per model.

### EmbeddingModel and TranscriptionModel

`embeddingLayer({ model?, provider? })` is an `EmbeddingModel` over `router::embed`: requests made together go as one call. `transcriptionLayer({ model?, provider? })` is a `TranscriptionModel` over `router::transcribe`, audio sent as base64 bytes.

- Name the embedding `model`: without one the router picks the first provider that embeds, and vectors from two models are not comparable.
- No live transcription (`transcribeLive`): the router has none. A URL as audio fails with `InvalidUserInputError`. A segment the router sends without both times is left out of `segments` (the whole text is in `text`).
- Calls wait just past the router's own budgets: 310 s for a transcription, 35 s for an embedding batch.
- Proven only in tests, against a stand-in router. The engine the workers run on has no embedding or speech-to-text model behind its router (`router::embed` reaches a provider whose upstream answers 404; `router::models::list` with `modality: "stt"` is empty), so neither has run with a real model.

### FrontDoor

For what iii's router cannot carry (a forced tool call, a provider-only option), a provider package (`@effect/ai-openai-compat`, `@effect/ai-anthropic`, …) may speak to the engine's own model front door, with the worker's own client key; a worker never holds a vendor's key. Where the front door is and which secret holds the key belong to the machine, so both come from the worker's environment, as `ANKI_PYTHON` does for `anki`: `III_FRONT_DOOR_URL` and `III_FRONT_DOOR_KEY` (`secret://NAME`). Never put either in a setting: anyone who can call `configuration::set` could send the key elsewhere.

```ts
import { OpenAiClient, OpenAiLanguageModel } from "@effect/ai-openai-compat";
import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import * as FrontDoor from "iii-effect-adapters/front-door";

export const model = OpenAiLanguageModel.layer({ model: "m-1" }).pipe(
  Layer.provide(
    FrontDoor.layer((door) =>
      OpenAiClient.layer({ apiKey: door.key, apiUrl: door.url })
    )
  ),
  Layer.provide(FetchHttpClient.layer)
); // needs IIIWorker
```

**What it guarantees**

- The address comes from `III_FRONT_DOOR_URL` only: no setting, `Config` provider or caller supplies it. It must be https, or plain http to this machine (`localhost`, `127.0.0.0/8`, `[::1]`), with no credentials in it; anything else fails with `FrontDoorUnavailable` before the key is resolved.
- The key is resolved from `III_FRONT_DOOR_KEY`, which must be a reference, through `secrets::resolve` each time the layer is built, and handed to the client as a `Redacted`. A value pasted into the variable fails without being repeated.
- The key is in no wide event.

**What it does not**

- **Advisory, as the tool gate is.** A worker that builds a provider package's client itself, with any address or key, is not stopped. The function given to `layer`, the `HttpClient` the worker provides and any client transform it configures see the key and can send it elsewhere: they are the worker's own, trusted code. Only the address handed to `make` is guaranteed to come from the environment.
- iii 0.27.1 does not hold a secret's consumers list between workers (see Secrets), so the client key is as safe as every worker on the engine.
- It skips the router: its routing, retries, catalog and record of the turn.
- A redirect: the client follows one as the worker's `HttpClient` does. Node's `fetch` drops the `authorization` header on a redirect to another origin; another `HttpClient` may not.

**What proves it**

- Observed on an iii 0.27.1 engine with OpenTelemetry on: `live/front-door.ts`, against a stand-in front door and a stand-in `secrets::resolve`. The key reached the front door as the bearer header, the request's span held its method, address and status only, and no span of the trace held the key or an `authorization` attribute.
- Proven only in tests: the front door in the environment used while a settings `Config` provider names another, which gets nothing; the addresses refused; a missing address or a pasted key failing with nothing resolved.
- Not done: the engine's real front door.

**iii functions:** `secrets::resolve` (each time the layer is built).

### ToolGate

Before a toolkit of this package runs a tool call, it asks a `ToolGate`, and its handlers' Layer needs one. That is the point: a model given other workers' functions through Effect is held to the same rules as an agent of iii's harness, instead of being the way around them.

> **The gate is advisory.** The engine enforces none of it. A Tool built by hand, a direct `call`, or a worker that leaves the gate out is not stopped; the `sessionId` the hooks see is whatever the worker says. And the gate refuses only what a hook refuses: **with no hook observing `harness::hook::on-pre-call`, every tool call runs.** When the engine's hooks cannot be read, every call is denied.

```ts
import { Effect, Layer } from "effect";
import { Chat } from "effect/ai";
import { preCallHooks } from "iii-effect-adapters/tool-gate";
import { toolkitFromEngine } from "iii-effect-adapters/tools";

export const agent = Effect.gen(function* () {
  const kit = yield* toolkitFromEngine(["todoist::tasks::list"]);
  const chat = yield* Chat.fromPrompt("What is due today?");
  return yield* chat
    .generateText({ prompt: [], toolkit: kit.toolkit })
    .pipe(
      Effect.provide(
        Layer.provide(
          kit.handlers,
          preCallHooks({ sessionId: "digest/2026-12-08" })
        )
      )
    );
}); // needs IIIWorker and a LanguageModel
```

`preCallHooks({ sessionId, agentId?, metadata? })` runs the engine's pre-call chain the way the harness runs it: the observers of `harness::hook::on-pre-call` whose `functions` and `sessions` globs select the call, in ascending `priority` (ties by target), each given the hook input (projected to its `input` paths) with the arguments as the previous one left them. `functions` entries are read as the harness reads them: `<namespace>/<glob>` holds in that namespace only, a globbed or empty qualifier reads as bare, a qualifier with no id as `*`, and `sandbox::<op>` and a sandbox adapter's `<adapter>::<op>` select each other (the harness learns which adapters exist from the engine; here the default `sandbox-libkrun` and any `sandbox-…` adapter a hook or the call names count, which can only ask more hooks). The namespace is where the SDK routes the toolkits' calls: `default` for `engine::*` and `configuration::*`, else the one the worker runs in (`III_NAMESPACE`, else `default`). An observer whose args the harness would refuse (an unknown `on_error`, a fractional `priority`, a negative `timeout_ms`) is skipped, as the harness skips it. The first `deny` or `hold` ends it; a rewrite of the arguments is what runs. A target that fails or times out denies, unless it observes with `on_error: fail_open`. `ungated` asks nobody: only for a toolkit of the worker's own functions.

**What it guarantees**

- With no pre-call hook observing, every tool call runs. When `engine::observers::list` fails, the call is denied, as the harness fails closed.
- A call the chain refuses does not run; the model gets a failed tool result, `CallFailed` with `code` `denied` or `held`, the hook's reason and `origin` naming the hook, and the refusal is logged on the wide event. Hooks are read at each call, so a guard added later applies to the next call.
- `approval-gate`'s own target, `approval::gate`, is asked through `approval::evaluate` instead: the same decision, with no pending approval written that no turn could resume.

**What it does not**

- **Advisory, as every gate outside the engine is.** The engine does not enforce it: a worker that leaves it out, or calls a function itself, is not stopped, and the callee sees this worker as its caller, with no agent mark. Only an engine-level gate or the agent's mark carried through every hop would close that (`docs/upstream.md`).
- **A hold refuses.** A call that needs a person's approval cannot wait outside a harness turn; hand the turn to `harness::send` where a person should be able to approve.
- No post-call hooks, no session records, no filesystem scope: the harness's transcript and its `on-post-call` chain do not run.
- Observer `filters` are not evaluated: an observer with filters is asked anyway, so a guard can only refuse more, but a rewriting hook may rewrite a call the harness would not have shown it. Sandbox aliases know only the default adapter, and the old mesh spellings of a call to another namespace are not tried: the toolkits call only in their own.
- The `sessionId` is whatever the worker says: observers scoped to harness sessions by glob do not see an Effect run unless its id matches.

**What proves it**

- Proven on a real engine: `live/tools.ts` and `live/language-model.ts`, on the engine the workers run on: `state::get` asked for by a model was refused by the engine's guard hook (`agent-guard`, which denies `state::*` to agents) and did not run; the same call ungated ran; a model's call of the script's own function passed the chain and ran.
- Proven only in tests: no hook allowing every call and an unreadable hook list denying; order, ties in byte order and the first deny; a hook's `verdict` ignored and a malformed deny still denying; the worker's namespace; `functions`, `sessions` and namespaced globs; a rewrite reaching the next hook and the call; fail-closed and fail-open; the `approval::evaluate` dry run; input projection; a held call not running.
- Not done: `approval-gate` itself (not installed on the engine the workers run on); evaluating observer filters.

**iii functions:** `engine::observers::list` (once per tool call), the observers' targets, `approval::evaluate` in place of `approval::gate`.

### Tools

iii functions as [`effect/ai`](https://effect.website) tools, so an agent written in Effect can use anything on the engine. Effect 4.2.1 marks `effect/ai` unstable, and this module follows it.

```ts
import { Effect, Layer } from "effect";
import { Chat } from "effect/ai";
import { preCallHooks } from "iii-effect-adapters/tool-gate";
import {
  toolkitFromContracts,
  toolkitFromEngine,
} from "iii-effect-adapters/tools";

import { reserve } from "./shop.ts";

export const agent = Effect.gen(function* () {
  const shop = yield* toolkitFromContracts(reserve);
  const chat = yield* Chat.fromPrompt("Reserve two of sku-1.");
  const response = yield* chat
    .generateText({ prompt: [], toolkit: shop.toolkit })
    .pipe(
      Effect.provide(
        Layer.provide(
          shop.handlers,
          preCallHooks({ sessionId: "shop/reserve" })
        )
      )
    );
  // Functions with no contract here, described by engine::functions::info.
  const state = yield* toolkitFromEngine(["state::get"]);
  return { response, state };
}); // needs IIIWorker and a LanguageModel
```

Also exported: `toolName` and `functionIdOf` (`a::b` to `a__b` and back, the mapping iii's provider workers use), `toolFromContract`, `ToolNameInvalid`, `FunctionUnavailable`.

**What it guarantees**

- A tool call is one `call`, in the generation's trace, never retried. A typed failure, a `CallFailed` (refused, timed out, not found, invalid input, a crash of the callee) and parameters the model got wrong come back to the model as a failed tool result and do not fail the generation; a defect in a toolkit handler of this worker still does.
- Contract tools check parameters against the input schema before calling; engine tools leave that to the callee, whose refusal is the tool result. An id with no provider-legal tool name that reads back as the same id fails with `ToolNameInvalid` before any call.

**What it does not**

- **No durability.** The agent loop lives in the worker's memory: a worker that dies mid-loop loses the turn, calls already made stay made, and there is no idempotency key. For a loop that survives restarts, use iii's `harness::send`.
- Engine tools are a snapshot, taken when the toolkit was built, and untyped: a typed failure through one reaches the model as `CallFailed{code: "undecodable_failure"}` naming only the tag.
- Engine tools' JSON Schemas go to the model provider as the engine wrote them. Through the router that is fine: its providers send tools without strict mode. Effect's own OpenAI and Anthropic packages, pointed at the engine's front door, send tools as strict by default and rewrite only the schemas of contract tools, so strict mode can refuse engine tools: set the provider's `strictJsonSchema: false` for them. A function whose request schema is not an object makes a tool most providers refuse.
- Tool names are checked against OpenAI's rule (letters, digits, `_`, `-`, at most 64); Gemini's wish for a letter or `_` first is not checked.

**What proves it**

- Proven on a real engine: `live/tools.ts`, on the engine the workers run on, with a scripted model: a contract tool's result and typed failure under the engine's pre-call hooks, an engine tool for `state::get` reading a key and returning the callee's refusal of bad parameters (ungated), and the same tool refused by the hooks. `live/language-model.ts`: a real model of two provider families calling a contract tool.
- Proven only in tests: a model naming a function outside its toolkit refused before anything runs; the tool-name mapping and its refusals; a function nobody serves; a crash reaching the model without stack or host path; a typed failure through an engine tool; a function the engine does not describe.
- Not done: durability of the agent loop; refreshing engine tools.

- A `CallFailed` reaches the model as its fields: `code`, `functionId`, `message`, and `origin` (the id of a function further down the chain, when that one failed). The `message` is what the callee said; for a crash, the defect's message without host paths or stack, internals included. A callee's declared failure is still logged at `ERROR` on its wide event.

**iii functions:** `engine::functions::info` (for `toolkitFromEngine`, one call per 32 ids), and the functions the tools are for. **Live script:** `live/tools.ts` needs the `state` worker; its model is scripted, the tools and calls are real, and it deletes its one state key.

### HttpApi

`serveHttpApi(api, { prefix })` serves an Effect `HttpApi` through the engine's `http` worker instead of a port of its own: each endpoint is one function, `<prefix>::<group>-<endpoint>` kebab-cased, routed by one `http::on-request` observer. `serveHttpRouter(app, routes)` does the same for an `HttpRouter` app, its routes named by hand.

```ts
import { Effect, Layer, Schema } from "effect";
import {
  HttpApi,
  HttpApiBuilder,
  HttpApiEndpoint,
  HttpApiGroup,
} from "effect/http-api";
import { serveHttpApi } from "iii-effect-adapters/http-api";

const Order = Schema.Struct({ id: Schema.String });
const Api = HttpApi.make("orders").add(
  HttpApiGroup.make("orders").add(
    HttpApiEndpoint.get("get", "/orders/:id", { params: Order, success: Order })
  )
);
const OrdersLive = HttpApiBuilder.group(Api, "orders", (handlers) =>
  handlers.handle("get", ({ params }) => Effect.succeed({ id: params.id }))
);
// GET /orders/:id, served by shop::orders-get. Provide IIIWorker and runMain it.
const Http = Layer.provide(serveHttpApi(Api, { prefix: "shop" }), OrdersLive);
```

**What it guarantees**

- Each request is one invocation, with a wide event (`http.method`, `http.route`, `http.status`, `http.cause`) and a trace in which Effect's server span sits under the function's. The app sees the function's span as the request's `traceparent`, whatever the client sent. The http worker itself continues a trace the client's `traceparent` names: on an engine, a request sent with one was found under that trace id, the function's and the app's spans included. Anyone who can reach the route can therefore add spans to a trace whose id they know. On an engine, SSE arrived in 3 chunks over 600 ms and 256 binary bytes arrived intact.
- The request body arrives as its exact bytes. UTF-8 text and JSON answers go back buffered; binary, other charsets, streamed and empty-without-content-type ones through the response stream.
- An answer the app gives, 4xx and 5xx included, is a successful invocation; a bad body gets the API's own 400.
- Each route is observed under a stable id, `<function id>#route`: a worker that restarts under the same name takes its routes back. A worker that leaves has its routes withdrawn, and they answer 404.

**What it does not**

- **A defect's message reaches the HTTP client.** A defect fails the invocation and the http worker answers 500 with its message; `iii-effect` takes this host's paths out, the rest is sent as written.
- No load balancing: a second worker on the same method and path fails its layer (`HTTP_ROUTE_CONFLICT`, or `OBSERVER_ID_CONFLICT` with the same prefix).
- The http worker's limits: bodies over 16 MiB get 413, no websockets, only the last value of a repeated query key or header arrives, and `HEAD` gets 405, and only whole `:name` segments route (a wildcard, an optional segment or a `:` inside a segment stops the layer at start).
- A streamed answer collapses repeated `Set-Cookie` and holds its invocation and a request slot open while it runs. A stream that fails after it started ends the response early, and the client cannot tell it from a complete one; a client that leaves mid-stream interrupts the handler and fails the invocation.
- The app sees every request at the origin `http://localhost`: build links from the `Host` and `X-Forwarded-*` headers, which the client chose, or from configuration.
- No durability: a request in flight when the worker dies or the engine restarts is lost. Group layers are built outside any invocation, so they cannot require `EvlogLogger`.

**What proves it**

- Proven on a real engine: `live/http-api.ts`, only on a throwaway engine of the same version, since the http worker's port of the engine the workers run on is not reachable from outside its machine: JSON, a typed 404, the API's 400, SSE streamed, router text and bytes, a rival worker refused, the trace nesting, a restart, and the routes withdrawn when the worker leaves.
- Proven only in tests: other charsets through the response stream; every `Set-Cookie` of a buffered answer; a path the http worker cannot route; `request_format`; the app's span under the function's whatever `traceparent` the request carried.
- Not done: websockets; load balancing; `HEAD`; streamed answers that keep repeated `Set-Cookie`.

**iii functions:** observes `http::on-request` with `args: { method, path }`. **Live script:** `live/http-api.ts` needs the `http` worker at `III_HTTP_URL` (default: port 3111 on this machine, the http worker's documented default). With OpenTelemetry on it also prints one request's trace. Its ids carry the process id and leave with the worker.

## Testing an adapter without an engine

Every test in `tests/` runs on `iii-effect`'s `testLayer()`, a worker without an engine, and `memoryState()`, iii's state worker in memory, which treats a stored `null` as absent as the engine does. One `memoryState()` passed to two test layers stands for two workers, or a restart; `testLayer({ onObserve })` sees every observer a worker sets up, and a test fires one by calling its target. From `tests/lock.test.ts`:

```ts
const shared = memoryState();
const worker = () => testLayer({ state: shared });
const section = Effect.sleep("5 millis").pipe(
  withLock("job", { lease: "5 seconds", poll: "2 millis", scope: "locks" })
);
const sections = Effect.forEach([1, 2, 3, 4, 5], () => section, {
  discard: true,
});
// Two workers on one state worker: never two holders at once.
await Promise.all([
  Effect.runPromise(sections.pipe(Effect.provide(worker()))),
  Effect.runPromise(sections.pipe(Effect.provide(worker()))),
]);
```

- Stand-ins for other workers are ordinary `implement`s served on the test layer; `tests/support/database.ts` is the `database` worker on `node:sqlite` (a fresh SQLite file in a temporary folder per call), exported as `iii-effect-adapters/testing/database` for other workers' tests. `testLayer({ state: () => {} })` is an engine without a state worker: every state call fails with `function_not_found`.
- `testLayer({ intercept })` runs around every call: `tests/support/lost-answer.ts` lets a call do its work and then fails it with `TIMEOUT`, which is how every lost answer above is tested; other tests delay calls to interleave fibers between a read and its compare-and-set, or fail them with an iii code.
- Without `intercept`, a state call in memory answers at once, so fibers never interleave between a read and its compare-and-set. A stand-in cannot fail with a code of its own choosing such as `SECRET_FORBIDDEN`: the engine passes the callee worker's own, which only the live scripts show.

Run them with `pnpm --filter iii-effect-adapters test`.

## Running the live scripts

Each script in `live/` proves its adapter against the engine in `III_URL`, prints `ok` per check, and exits 0 when every check passed, 1 when one failed. A script that refuses to run because it would leave something behind exits 2 (`metrics.ts`: 1). `OTEL_ENABLED=false` keeps the output to the checks and the wide events. From the repository root:

```sh
III_URL=<engine> OTEL_ENABLED=false node packages/iii-effect-adapters/live/lock.ts
# or with III_URL from the repository's .env:
OTEL_ENABLED=false pnpm --filter iii-effect-adapters live live/lock.ts
```

What they create is named `signalbox-live-…` (`signalbox_live_…` for tables and metrics, `SIGNALBOX_LIVE_…` for secrets and variables), most with the process id. A script that would leave something behind refuses to run unless `III_LIVE_ALLOW_RESIDUE=1`.

| Script | Needs | Leaves behind |
| --- | --- | --- |
| `key-value-store.ts` | `state` | nothing |
| `rate-limiter-store.ts` | `state` | nothing |
| `lock.ts` | `state` | nothing |
| `schedule.ts` | `cron`, `state` | nothing |
| `queue.ts` | `queue`; `III_LIVE_ALLOW_RESIDUE=1` | the queue definition `signalbox-live-queue` |
| `stream.ts` | the engine only | nothing |
| `metrics.ts` | OpenTelemetry to the engine; `III_LIVE_ALLOW_RESIDUE=1` | about 40 metric points, in memory for an hour |
| `sql-client.ts` | `database` | nothing, or an empty `sqlite_sequence` table with `III_LIVE_ALLOW_RESIDUE=1` |
| `config.ts` | `configuration`, `secrets`; `III_LIVE_ALLOW_RESIDUE=1` | the configuration entry `signalbox-live-config` |
| `secrets.ts` | `secrets` | nothing |
| `tools.ts` | `state` | nothing |
| `language-model.ts <model>...` | `llm-router` with a provider for each model | nothing; about six short model turns per model are spent |
| `http-api.ts` | `http`, its address in `III_HTTP_URL` | nothing |

## Files

| File | For |
| --- | --- |
| `src/key-value-store.ts` | `KeyValueStore` on one state scope |
| `src/rate-limiter-store.ts` | `RateLimiterStore` on state: fixed window and token bucket |
| `src/lock.ts` | `withLock` and `LockTimeout`: a lease claim in state |
| `src/schedule.ts` | `schedule`: a job observing `cron::on-tick`, with `overlap`, `claim` and `missed` |
| `src/schedule-missed.ts` | The job's records in state: the fire claimed across copies, the last fire handled, the missed-fire check |
| `src/schedule-owed.ts` | The catch-up owed in `"skip"` mode: one missed fire, run once the run in progress ends |
| `src/cron-expression.ts` | `Cron` to iii's expression, the superset guard, `cronForInterval`; re-exported by `schedule` |
| `src/queue.ts` | `defineQueue`, `QueueConfig` and the `queue::define` contract |
| `src/stream.ts` | `IIIStream`, `toIIIStream`, `fromIIIStream`, `StreamFailed` |
| `src/metrics.ts` | `layer`: Effect's metric registry read into the SDK's meter |
| `src/sql-client.ts` | `SqlClient`: options, `make`, `layer` |
| `src/sql-connection.ts` | Where each statement goes, read or write, plain or in a transaction; how a transaction ends, an unanswered commit included |
| `src/database.ts` | The `database` worker's contracts, its wire forms, its errors as `SqlError` |
| `src/config.ts` | `layer(settings)`: a `ConfigProvider` over a worker's settings |
| `src/secrets.ts` | `resolveSecret` and `SecretUnavailable` |
| `src/tools.ts` | Toolkits from contracts and from the engine; the tool-name mapping |
| `src/front-door.ts` | `layer`, `frontDoor`, `checkAddress`, `FrontDoorUnavailable`: a provider package's client for the engine's front door, from the worker's environment |
| `src/tool-gate.ts` | `ToolGate`, `preCallHooks`, `ungated`: the harness's pre-call chain run for a worker's tool calls |
| `src/language-model.ts` | `LanguageModel` on `router::complete` and `router::chat`: `layer`, `model`, `make` |
| `src/router-wire.ts` | `llm-router`'s functions as contracts, its frames and messages, its failures as `AiError` |
| `src/router-prompt.ts` | A prompt as the router's messages and tools; its answer as response parts |
| `src/media-models.ts` | `EmbeddingModel` on `router::embed`, `TranscriptionModel` on `router::transcribe` |
| `src/http-api.ts` | `serveHttpApi`, `serveHttpRouter`, `httpApiRoutes`, `routeObserverId` |
| `src/http-payload.ts` | The http worker's payload and reply schemas, `request_format`, web `Request` in and `Response` out |
| `tests/` | Each adapter against `testLayer()` and stand-ins, no engine needed; `tests/support/` holds shared stand-ins |
| `live/` | One script per adapter that proves it on a real engine |
