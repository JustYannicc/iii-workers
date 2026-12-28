# iii-effect-adapters

Parts of [Effect](https://effect.website) 4.2.1 that run on an iii engine: each adapter backs an Effect service or capability with an iii worker's functions, through [`iii-effect`](../iii-effect/README.md) contracts. Each adapter is its own file, its own test and its own live script, so one can be read, reviewed or removed without the others.

[docs/effect-on-iii.md](../../docs/effect-on-iii.md) is the map of what works on iii and why; [`iii-effect`](../iii-effect/README.md) is the base every adapter is written on. Checked against Effect 4.2.1 and iii 0.27.1.

## The adapters

| Effect service or capability | Import | Backed by | Guarantees | Limit |
| --- | --- | --- | --- | --- |
| `KeyValueStore`, and on it `Persistence`, `PersistedCache` | `iii-effect-adapters/key-value-store` | `state`: `get`, `set`, `delete`, `list_keys`, `compare-and-set` | `modify` loses no concurrent update to its key | `clear` and `size` are O(n) and not atomic; no TTL; a write with no answer may have landed |
| `RateLimiterStore` for `RateLimiter` | `iii-effect-adapters/rate-limiter-store` | `state`: `get`, `compare-and-set` | a limit holds across every worker on the engine whose clocks agree | not fair under contention; no adaptive limiting |
| A lock across workers (`withLock`) | `iii-effect-adapters/lock` | `state`: `compare-and-set`; `get` when a waiter gives up | one holder at a time while the lease runs | the lease is the only guarantee: no fencing, no renewal while held |
| A job on a `Cron` (`schedule`) | `iii-effect-adapters/schedule` | `cron`: observes `cron::on-tick` | each fire is one invocation with its own wide event | fires missed while nobody observed are lost |
| A service's changes as an event (`changes`) | `iii-effect-adapters/changes` | the event's own observers (`isObserved`); `state`: `get`, `compare-and-set` for the cursor | while observed, each change emitted at least once, in the service's order within a poll; nothing polled while nobody observes | delivery to each observer is iii's: at most once, nothing kept for one that is away |
| One chat following one thing until it is done (`watching`) | `iii-effect-adapters/watch`, `iii-effect-adapters/watch-contract` | the watch's own observers (`observerFilters`); `state`: `get`, `list`, `compare-and-set`, `delete` | each piece of news told at least once, held while the chat does not observe; ends by itself | what came and went between two looks is not seen |
| A work queue (`defineQueue`) | `iii-effect-adapters/queue` | `queue`: `queue::define` | journaled once enqueued (not fsynced), delivered at least once | no dedup, no delay, unordered unless `fifo` |
| A `Stream` in a payload or result | `iii-effect-adapters/stream` | the engine's streams, through the SDK | backpressure reaches the writer; an early stop cancels it, late | read once; a writer's typed failure arrives as `STREAM_ABORTED` |
| `Metric` | `iii-effect-adapters/metrics` | the SDK's OpenTelemetry meter, read with `engine::metrics::list` | every kind reaches the engine, last values included | in the engine's memory for one hour; histograms become counters |
| `SqlClient`, and on it `SqlModel`, `Migrator`, SQL `Persistence`, `PersistedQueue` | `iii-effect-adapters/sql-client` | `database`: `query`, `execute`, the transaction functions | a transaction it holds the id of is ended by commit or rollback, or else by the worker's deadline | SQLite or PostgreSQL with compatible column types (see SqlClient below); no savepoints |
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

A job the engine runs on a cron: `schedule(options, run)` serves a function `id` that observes `cron::on-tick`, so each fire is one invocation with its own wide event and trace. A run by hand, a call of the function with `{}`, runs the job now only for a job that allows it (`manual: "allow"`).

```ts
import { Effect, Layer, Result } from "effect";
import { runMain } from "iii-effect";
import { cronForInterval, schedule } from "iii-effect-adapters/schedule";

import { worker } from "./shop.ts";

// Every 5 minutes. A call of shop::sweep runs nothing unless the job says `manual: "allow"`.
const sweep = schedule(
  {
    id: "shop::sweep",
    cron: Result.getOrThrow(cronForInterval("5 minutes")),
    description: "Releases stale reservations.",
  },
  ({ scheduled }) => Effect.log(`sweep for ${scheduled.toISOString()}`)
);

runMain(sweep.layer.pipe(Layer.provide(worker)));
```

**What it guarantees**

- `cron` is an Effect `Cron` or a 5- or 6-field string, in UTC unless the `Cron` has a zone. A UTC `Cron` that does not restrict both day-of-month and weekday converts exactly; anything else observes a wider UTC expression and checks each tick with Effect's `Cron.next`, so DST behaves as in Effect (`job.conversion` says which). On an engine, a job every 2 seconds ran 1 to 3 ms after its scheduled time.
- The wide event carries `cron.expression`, `cron.scheduled`, `cron.actual`, `cron.manual`, and `cron.skipped` with the reason. `overlap`: `"skip"` (default) skips a fire while the last run runs, `"allow"` runs both.
- **Only the engine runs a job.** A tick counts only when the invocation names the job's own observer, `<id>@cron::on-tick`, which only the engine sets and only the cron worker activates: a call with a tick of the caller's own making, or naming another observer, is skipped as `"not delivered"`, and so is a run by hand (`{}`) unless the job says `manual: "allow"`, for a job an early run of which is harmless. Anyone who can reach a job's function (an agent among them) cannot run it at will. A worker's tests fire a job as the engine would with `fire(job, at?)` from `iii-effect-adapters/testing/schedule`. Such a job is registered as `caller_bound`, unless it says `manual: "allow"`.
- `onBehalf: "nobody_else"` puts that mark on the job's function, as on any contract. A job carries no other, since nobody is there at a tick to approve anything.
- One observer per job, id `<id>@cron::on-tick`: a second copy under another worker name fails to start (`OBSERVER_ID_CONFLICT`), a restart under the same name takes the observer over at once, and a tick for a scheduled time already seen is skipped.
- `cronForInterval` turns "every N" into cron when N divides a minute, an hour or a day, and fails with `IntervalNotExpressible` and the reason otherwise (90 s, 7 h).

**What it does not**

- Fires missed while the worker, the cron worker or the engine was down are lost. A schedule that must make up for missed fires, or queue, is one of iii's saved schedules: `cron::schedules::create` with `missed: "run_once"` or `overlap: "queue"` (iii's `cron` 0.23 or later).
- A new worker name within about 30 seconds of a crash fails to start. The duplicate-tick guard is per process and remembers 64 ticks.
- A zoned or both-days job runs an invocation for every tick of its superset: a daily America/Chicago job gets 730 ticks a year for 365 runs. Zone offsets are sampled for 24 months at start, so new zone rules need a restart. Inside a daylight-saving gap that does not end on the hour (Lord Howe, Chatham) or a skipped calendar day (Apia, 2011), a job due in or just after the gap can differ from Effect's own `Cron` by a fire or two: five of 3,200 random crons in a year-long comparison.

**What proves it**

- Proven on a real engine: `live/schedule.ts`, on the engine the workers run on: a job every 2 seconds runs from cron and by hand, and refuses a stray copy.
- Proven only in tests: a repeated tick ignored; a tick a caller sends refused; DST and zone behaviour (compared with Effect's `Cron` over a year); a tick while the last run runs, skipped or run beside it.

**iii functions:** observes `cron::on-tick` with `args: { expression }`. **Live script:** `live/schedule.ts` needs the `cron` worker and checks no observer or function is left.

### Changes

A service's changes as an event, offered the way iii's stock workers offer theirs (`email::on-new-mail`, `state::on-changed`): a private function `<worker>::on-<thing>` that only the worker calls and anyone observes. For a service whose webhooks cannot reach the engine, `changes({ event, poll, every, … })` polls behind it. Each tick is one call of `<event>::poll` (internal, with its own wide event), which asks the service what changed since a cursor kept in `state` and raises the event once per change.

**Events.** An event about content in a service (a new release, a task changed, a change to a list) keeps these nine rules, and `changes()` gives all nine. Raising again, its bound, giving up and the due list are `changes()`'s: a worker that raises from a webhook or a backend of its own says on its wide event, with a code, when a raise fails, and says in its README what it does next. Of this repository's workers: youtube keeps a due list with a bound of its own; audible raises it again at its next check, up to its `eventAttempts`, then gives it up and says so; luma and swiss-open-data raise it again at their next look, with what else that look found, without a bound; anki, asvz, chat-history, health, home, media, migros, plex and watching drop it, having said so (media in its log: a job raises after its invocation has answered).

- **At least once, never promised exactly once.** It raises an event first and then records that it did by compare-and-set, so a crash or a lost record between the two raises it again rather than losing it.
- **An `event_id` that depends only on the change itself,** the same in every copy and different for every change, which a subscriber that must act once deduplicates on. For a release it is the service, account and item. For a change of state it is the record and something that only grows: the service's own change time or version for that record where it has one, otherwise a counter kept with the record and advanced by the same compare-and-set that records the change. It is never built from the states themselves, which repeat when a state goes back and forth, nor from anything a single look may fail to fetch.
- **A starting point, then only what was raised.** A worker's first look records what already exists as its starting point and raises nothing for it. After that, only what was raised is recorded as seen; something that does not yet qualify (a broadcast still live) is not recorded.
- **Nothing lost silently.** A look that could not record what it raised, or that skipped something it could not read, says so on its wide event with a code.
- **Raising again is bounded by what a failure proves.** A worker raises through the engine (`raise(event, payload)` from `iii-effect`, which calls with `dispatch: "remote"`), so an answer means the engine took the event and passes it on to observers itself, and a refusal means it did not. With the default dispatch a function the worker hosts runs in its own process: observers still get the event, but from a buffer the SDK sends a few milliseconds after the call has answered, so a worker that stops right after the answer loses the event although the raise succeeded. A try is claimed by compare-and-set immediately before that event's raise. A raise the engine refused (iii's `function_not_found` or `FORBIDDEN`) never landed: the event stays due and is raised again at every look, without bound. A raise that landed but could not be recorded, or that may have landed (it timed out, as `TIMEOUT`, was interrupted, or its answer was lost), counts toward a number of attempts the worker's README names; once it is reached, the worker stops raising that event and reports `gave_up`. A raise made while the worker has no connection to the engine is held by the SDK and fails as `TIMEOUT` when the connection is not back in time, which does not say whether it was sent, so it counts. A raise that fails leaves that event due and the look goes on to the next one: order across events is not promised, only that each event's own attempts are counted.
- **Giving up is final.** When a worker gives up on an event (its attempts at a raise that may have landed are used up), it removes it from the due list, records it as seen, and reports `gave_up` with the `event_id` on the wide event. A restart or another copy does not bring it back. So the promise is at least once, except for an event the worker gave up on, which is always reported with its id. Only events the engine refused stay due, and those are what the cap bounds.
- **A full due list holds the look.** At most N events wait to be raised per account (a setting, default 1,000, named in the README). When the list is full, the look does not advance: it records nothing new as seen, does not move its cursor, reports `due_full` with a code on every look, and raises again what is due. Once the engine takes events again the list drains and the look carries on from where it stopped. Nothing is re-baselined, since a first look raises nothing for what exists and would lose what was not recorded.
- **An unreadable record stops the look.** A record the worker cannot read is never replaced by a new starting point, which would raise nothing for what it held and lose what was due. The look raises nothing, moves nothing, and says `record_unreadable` on every look until a person clears the record with the worker's named reset function, a write that agents are denied.
- **What an event carries.** What identifies the change, and what is public about it (a public video's title, channel and link). Never private content: a message's text, a health value, an amount, nor the service-side account name, email or id of a person. The person's own account label (connect's label for a linked account) may go. Each worker's README says what its events carry.

**The `event_id` recipe.** `changes()` takes the id from the change (`C extends { event_id: string }`) and never builds one. Build it as `<account>/<record id>/<what only grows>`: the service's own change time or version of the record (Todoist's `updated_at`, Google Calendar's `updated`), never the poll's cursor or sync token (two copies reading the same cursor would then raise one change under two ids), never the kind of change (which depends on what the cursor already covered), never the record's content. A deletion or a cancellation is marked and keeps the service's change time (`<account>/<record id>/deleted/<time>`), so a record deleted, restored and deleted again is deleted twice; only where the service reports it with nothing but the record's id does a fixed marker stand alone, and a subscriber that dedupes then drops a second deletion. **What a poll must guarantee about ids it builds.** `changes()` receives only the `event_id`, so a poll that builds one from a counter of its own owns that counter's promise: a held look asks again from the same cursor, and the same change must come out with the same id whatever else changed meanwhile, in every copy. A counter kept per record in the cursor does: it is written with the cursor, by its compare-and-set, and read back unchanged by a held look. A running counter over a list the service may reorder does not, and neither does anything read from the clock or counted in memory.

```ts
import { Effect, Layer, Schema } from "effect";
import { defineFunction, runMain } from "iii-effect";
import { changes, refusedPoll } from "iii-effect-adapters/changes";

import { api, settings, worker } from "./shop.ts";

const OrderChange = Schema.Struct({
  event_id: Schema.String,
  order_id: Schema.String,
  kind: Schema.Literals(["placed", "shipped"]),
});
// The event: what identifies the change. Subscribers read the order through the worker's functions.
export const orderChanged = defineFunction({
  description:
    "Called by shop once per order placed or shipped. Only shop calls it.",
  id: "shop::on-order-changed",
  input: OrderChange,
  output: OrderChange,
  private: true,
});

const orders = changes({
  // How many tries a change may have before it is given up on: a setting.
  attempts: Effect.map(settings.get, ({ eventAttempts }) => eventAttempts),
  event: orderChanged,
  every: Effect.map(
    settings.get,
    ({ pollSeconds }) => `${pollSeconds} seconds` as const
  ),
  // One request per tick. Without a cursor, answer only where now is.
  poll: (cursor) =>
    api.ordersSince(cursor).pipe(
      Effect.map(({ orders, next }) => ({
        changes: orders.map((order) => ({
          // The record and the shop's own change time: the same in every copy.
          event_id: `${order.id}/${order.updated_at}`,
          kind: order.status,
          order_id: order.id,
        })),
        cursor: next,
      })),
      // The service's refusal, with the wait it asked for.
      Effect.mapError(refusedPoll)
    ),
});

runMain(
  orders.layer.pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
```

**Options.** Besides `event`, `poll` and `every`, each a setting where it is a number or a duration:

| Option | Default | What it does |
| --- | --- | --- |
| `attempts` | 5 | Tries a change may have before it is given up on (`gave_up`) |
| `dueLimit` | 1,000 | Changes waiting behind a held cursor before each look says `due_full` |
| `raisesPerLook` | 25 | Raises one look makes; the rest stay due, unclaimed (`more_due`), and the next look comes a second later |
| `lookLimit` | 2 minutes | How long one look may take; a look past it fails, as after a call lost in an engine restart, and its lock's lease is this and 30 seconds |
| `keys` | one record, `""` | The keys that each keep their own records, lock and due list (one per account; one per channel under an account), read every look; `poll(cursor, key)` is asked once per key, and one key failing does not hold the others. For every connected account of a service, connect's kit has the list: `service.connected` |
| `also`, `route` | `event` alone | More events of the same change raised from the same look (an upload, a live stream); `route(change)` names the event a change goes on, and the look runs while any of them is observed |
| `whileObserved` | `true` | `false` looks at every tick with nobody observing, for a worker whose starting point or tracking must run regardless |
| `slot` | scope `changes`, key the event's id | Where the records are kept |

A poll can say what it skipped (`unreadable`), why it started again (`restarted`), and codes of the worker's own (`said`, such as `beyond_newest`), which the look reports beside its own. It reads the clock itself where it needs the time.

**What it guarantees**

- Nothing is polled while nothing observes the events (unless `whileObserved: false`): the loop asks the SDK's `isObserved` (what the engine last told this connection; no call is sent) before every tick, and the look checks again. A restarted worker sees the observers that were there at once.
- One poll per tick and key however many observe, every `every` (read before each wait, at least 10 s). The loop waits 10 s before its first poll, so a restart does not poll the moment it is back. A poll answering `more: true`, or a look that left changes due past `raisesPerLook`, is followed by another a second later. With `keys`, only the key that has more is looked at again then, and any other when its own `every` is over (`its turn is later` in its look until then): two accounts with much to read do not keep each other going, and a quiet one is not asked for more often.
- A look has `lookLimit`: a call in flight when the engine restarts is never answered, so a look that has not finished by then fails, and the next tick looks. A `PollFailed` (the service said 429, 5xx, timed out) doubles the wait, up to 30 minutes and never below its `retry_after_ms` (of which a day at most counts, so an odd answer cannot silence an account for years), and resets on the next success. `refusedPoll` makes one from connect's `ServiceRefused` and keeps its `retry_after`. With `keys`, a key that fails waits the same way by itself (`waiting after a refusal` in its look, no request sent, kept in memory; a poll called by hand, without the clock's `due_only`, asks it now) while the others go on; the clock keeps ticking even when every key waits, so a key that is new, or was asked again by hand, is looked at within `every`. Only an answer of the service ends a wait early, or a `::poll::reset`, or the key's records going with a removed account (the refusal was that account's, and must not hold up another signed in under its name); both have the clock look at once; a refusal in a look that was already running sets a new wait. The engine not answering (a restart) waits one tick.
- **Two records per key**, each written by its own compare-and-set: the cursor (scope `changes`, key the event's id, or `<that>/<key>`) and, beside it at `<that>#due`, what is due behind it (each change's tries, the changes raised while the cursor is held, those given up on, and the look that last wrote it). Every write of either carries the record's `version` and one, the emptying of the due list included, so a record never returns to a value a stalled copy read before: that copy's compare-and-set conflicts and it raises nothing. Every write of the due list also carries `cursor_version`, the cursor's version it was planned from, and a look reads the due list before the cursor: a look whose due list was planned from a newer cursor than the one it read stops with `another_copy`, asking the service nothing (its own writes never leave that: a reset came between its two reads, and another look started again after it), and one whose due list is older than its cursor (the cursor moved and the list was not emptied after it) starts the list afresh. A due list missing beside a cursor reads as unreadable, never as empty. A claim rewrites only the due list; the cursor is written at most once a look, when it moves. Keep a key's cursor small: one key per source, rather than one cursor holding every source.
- **The order of writes**, and what a crash between them leaves: 0. A first look (no cursor): the due list first, planned from the cursor about to be written, then the cursor; a crash between the two leaves no cursor, and the next look starts again. A restart (a cursor and its due list there): the cursor first, then the due list emptied, as in 3; a crash between the two leaves a due list planned from an older cursor, which the next look drops. So there is never a cursor without its due list, nor a due list planned from a newer cursor than the one beside it, and a restart whose writes fail is tried again at the next look.
  1. Each claim: a compare-and-set of the due list, from what this look last wrote of it, immediately before that change's raise. A look that loses this compare stops there with `another_copy` and never re-reads; the other copy carries on. A crash after a claim and before its raise leaves that one try counted, and the change still due.
  2. Each raise. A crash after a raise was taken and before the next write of the due list leaves it unmarked as raised: the next look raises it again, under a claim of its own (at least once).
  3. When nothing behind the cursor is due: the cursor, by compare-and-set from what the look read, and only then the due list emptied. A crash between the two leaves the cursor moved and a due list holding only what is now behind it, which the next look drops; emptying first would lose the counts and let a change be tried past `attempts`.
  4. When something is still due: the due list alone, with what was raised, tried and given up on; the cursor is not written. If that write fails, the look says `not_recorded` (state did not answer) or `another_copy` (another copy wrote the due list first): what it held (the raised marks, a try given back) is lost, and the next look raises those changes again under claims of their own.
- **Bytes a look writes**, for a cursor of `P` bytes and a due list of `D` (about the length of each change's `event_id` and a count, for the changes waiting): each claim sends the due list twice (the expected value and the new one), so `2·D` a claim, at most `raisesPerLook` claims; the cursor, when it moves, `2·P`; emptying the due list, `2·D`. A look of 25 raises over a due list of 25 short ids is about 25 × 2 × 1.5 KB, some 75 KB, whatever the cursor's size, and the cursor's bytes once.
- **At least once.** The changes of a look are raised in the order `poll` gave them, each claimed in the due list immediately before its raise. The cursor moves, by compare-and-set from the value the look read, only once nothing behind it is due, and the due list then empties. A crash or a lost record in between raises again under the same `event_id`.
- **A failed raise holds nothing else.** It leaves that change due and the look goes on to the next one; what was raised meanwhile is kept as raised in the due list, so the next look raises only what is still due. Order across changes is not promised.
- **A starting point.** The first look of a key (no cursor), and a look whose `poll` answers `restarted` (`token_dropped`, `account_changed`, `settings_changed`: the cursor could not be used), records where now is, raises nothing, and says `starting_point`. While nothing observes, the cursor stays: the first subscriber back gets what changed meanwhile, as long as the service still honours the cursor.
- **Raising again, bounded by what a failure proves**, `attempts` tries per change.
  - Each raise goes through the engine (`raise`, with `dispatch: "remote"`), never in-process, so the engine's answer says whether it took the event, and a worker that stops right after the answer does not lose it.
  - A try is claimed by compare-and-set immediately before that event's raise: one claim per raise, never a reserve of several. A look stopped part way leaves at most the one raise in flight counted, and that raise may have landed. A claim whose answer is lost costs one try of one change, and the look stops there (`not_recorded`).
  - A raise the engine refused (`function_not_found`, `FORBIDDEN`) never landed: its try is given back, in the look's next write of the due list, which is a compare-and-set over the record holding this look's own token, so a give-back never takes away a try another copy made. Any other failure (`TIMEOUT`, interrupted, an answer lost) may have landed and keeps its try.
  - The count of tries is kept in the due list and advanced by the same compare-and-set that claims, so a restart or another copy continues it; the bound is per event, not per copy. A held look keeps the tries of the changes its poll answered, so the bound needs a poll that answers the same changes from the same cursor: a change a poll leaves out once and answers again later starts its tries again.
  - Once a change has had `attempts` tries, the look gives up on it: it is not raised, the look says `gave_up` with its id (`changes.gave_up`, and `gave_up` in the answer), and the rest go on. Giving up is final: the id is kept in the due list while the cursor is held, so neither a restart nor another copy raises or reports it again, and once the cursor moves past it, it is behind the cursor for good. The look that gives up reports the id whatever its write answers, so an id given up on is reported at least once, possibly twice, never zero times, except when the worker stops in the middle of that look and its wide event is lost. `gave_up` can come with other codes: read the `gave_up` field.
- **A full due list holds the look**, `dueLimit` changes pending: taken onto the due list (tried, or refused and given back) and neither raised nor given up on. Once that many are pending, the look takes no new change onto the due list: the others wait at the service, behind the held cursor, and are neither claimed nor raised. The look says `due_full` (and `changes.due`, how many are pending) at every look until the engine takes events again; then the pending drain and the look takes the next ones from where it stopped. What was raised while the cursor is held stays on the due list until the cursor moves, so it is bounded by what one poll answers: a poll pages (`more: true`) rather than answering more than it can hold.
- **An unreadable record stops the look.** A cursor or due list this version cannot read is never replaced by a starting point: the look raises nothing, moves nothing, and says `record_unreadable` (with the record's scope and key, and how to clear it) at every look. `<event>::poll::reset` (internal, a write, denied to agents by agent-guard's `*::poll::*`) clears a key's two records, the due list first, and the next look starts from now; what was due is not raised. It takes no lock: a look between its two takes finds a cursor without its due list and stops with `record_unreadable`, writing nothing, so the reset leaves nothing behind.
- **Whose the records are.** A poll that answers `owner` (the connected account it read, `ownerOf` from `removed-accounts`) has it kept beside the cursor. `changes(…).kept` then says which accounts records are kept about, found by their keys in `state` and not by the settings, and deletes one account's: the due list, the cursor and the lock, under the key's lock, after reading again whose it is. A cursor of one account is never used for another: when a poll names a different account than the one stored, as after somebody else signed in under the same name, the look raises nothing, both records are deleted (the cursor first: cut short there, the next look starts from now all the same), it says `restarted: "account_changed"`, and the next look starts from now. A cursor that cannot be read is not deleted with its account, and is said once in the log. [`removed-accounts`](https://github.com/JustYannicc/iii-workers/tree/main/packages/removed-accounts) calls it when the person removes the account.
- **Nothing lost silently.** The poll's wide event carries `changes.event`, `changes.found`, `changes.emitted`, `changes.more`, `changes.skipped` (`nobody observes`, `already polling`, `another copy is looking`, `first poll: starting from now`), with `keys` the same in each of `changes.looks` (and there `waiting after a refusal`, `its turn is later`), `changes.restarted`, `changes.said`, and `changes.codes`, each with its details: `raise_refused` and `raise_failed` (`changes.failed`: the change's id, the engine's code, the reason), `not_recorded` (a write state did not answer, which may have landed; `changes.not_recorded`, the ids raised and not recorded), `another_copy` (another copy wrote the key's records since this look read them, or a reset and another look came between its reads: this look stops and the other carries on; `changes.not_recorded` as above), `gave_up` (`changes.gave_up`), `due_full` (`changes.due`), `more_due`, `starting_point`, `restarted`, `record_unreadable` (`changes.record_unreadable`), and `unreadable` (`changes.unreadable`, what `poll` said it skipped). The poll function answers the same, and with `keys`, each key's look in `looks`.
- **Size.** iii's stock `state` worker (0.23.5, on iii 0.27.1) took a 16 MiB value by `state::set` and by `state::compare-and-set`, and read it back whole; no smaller limit was found (`live/state-size.ts`). It saves every 5 seconds, so a large record costs at every write: hence one key per source and a due list beside the cursor.

**What it does not**

- iii delivers each call of the event to each observer at most once and keeps nothing for an observer that is away: while others observe, one that is away misses what they got. A subscriber that must not miss anything after an absence reads the current state through the worker's functions when it is back.
- No order across changes or polls is promised to an observer: a failed raise lets later changes go first, and the engine runs deliveries concurrently.
- A worker runs as one copy: the engine refuses a second process with the same worker name. Should two copies still overlap (a restart), a look holds a lock per key (`iii-effect-adapters/lock`, scope `<scope>-looking`, a lease of `lookLimit` and 30 s), and a copy that finds another looking skips that tick with `another copy is looking`. **The lock saves work; the count in the due list is the bound.** A lease is judged by two machines' clocks: the holder writes when its claim ends by its own clock, and a waiter compares that with its own. A look ends within `lookLimit` by the holder's clock and the lease runs 30 s past it, so the lock keeps copies apart while the waiter's clock runs no more than 30 s ahead of the holder's. A lease can still run out (a waiter's clock further ahead, a look stalled) and two copies then look at once; each try is claimed by compare-and-set immediately before its raise, so only one of them claims from a given record and the other stops, and a change is still tried at most `attempts` times. The state worker saves every 5 seconds without fsync: a hard kill of it can roll the cursor back, and the changes since are raised again.
- Webhooks: none of ours reach an engine kept off the internet. A service whose webhooks can reach it calls the same event from its webhook handler, with the same contract, and needs no `changes()`.

**What proves it**

- Proven on a scratch engine: `workers/todoist/live/task-events.ts` runs the todoist worker against a stand-in for connect and Todoist (which refuses to start where connect is served) and a subscriber written with the plain SDK, through restarts of the worker, the subscriber and the engine under Compose: every change arrived once, without a task's words. `live/private-events.ts`: a call of a private event by another worker is refused by the engine (`FORBIDDEN`: only the worker that hosts it calls it), while its observer gets what the worker raises; the `::poll` function, internal only, runs for any caller, which is why agent-guard denies `*::poll` and `*::poll::*` (and `*::on-*`) to agents. `live/state-size.ts`: the size above.
- Proven in tests, in CI: `tests/changes-restarts.test.ts`: a copy stalled after reading its due list, and one stalled after reading its cursor, while another copy timed the change out and gave it up, raise nothing (tried exactly `attempts` times, `gave_up` once); with the due list read first, the version or the cursor tie alone closes both, and the test fails with both removed, or with the cursor read first and no tie; a subscriber that knows only the event's id receives every change while it observes, after the worker restarts, after it was away itself (nothing polled meanwhile), and after the engine was away (calls failing, no observer known), and after calls of a poll were never answered, each once; a second copy trying to look while the first looks skips, and the change is raised once; with the lease run out and two copies looking at once, a change that keeps timing out is still tried exactly `attempts` times. `tests/changes-reset.test.ts`: a look between a reset's two takes writes nothing, and the key starts again from now (the test fails with the cursor taken first); a look that read its due list before a reset and its cursor after another look started again stops and asks the service nothing (the test fails without that check). `tests/changes.test.ts`: every raise is sent with `dispatch: "remote"`; every write of the due list carries a version above the last, the emptying writes included (each emptying write also moves `cursor_version`, so the record would not return to an earlier value without it; the test pins the version alone); nothing polled while unobserved, or polled regardless with `whileObserved: false`; the first poll starts from now; changes in order and the cursor moved; a failed raise leaves only that change due while the rest go out; a raise that timed out gives up after `attempts` tries with `gave_up`; the bound holds per event across a restart and another copy, and two copies taking turns never raise one event more often than it; giving up reported once with its id and never raised again, reported even when its write lands and the answer is lost; a raise the engine refused stays due past `attempts` and goes out once the engine answers; a full due list keeps the cursor and says `due_full`, then each change arrives once; a look stopped at its first raise three times gives up no change it never raised; a claim's answer lost three times costs that one change its tries; at most `raisesPerLook` raises a look, the rest next; an unreadable record stops every look until reset; changes raised and never recorded stop after `attempts` tries; a restart raises nothing, and a restart whose cursor write fails leaves the key looking, not stalled; a refusal keeps the cursor; the clock's tick and its backoff on `TestClock`; a poll by hand while another runs. `tests/changes-keys.test.ts`: a record per key, one key failing holding no other, a refused key asked again only after the wait the service named and then after a doubled one, the poll failing only when every key did, each change on the event its route names, the poll's own codes.
- Not done: webhooks; per-subscriber cursors (every observer shares the one cursor).

**iii functions:** `state::get`, `state::compare-and-set` (the cursor, the due list, and the lock that keeps copies apart), `state::list_keys` and `state::delete` (the reset, and `kept`); the SDK's `isObserved`. Registers `<event>` (and each of `also`), `<event>::poll` and `<event>::poll::reset`.

### Watch

One chat follows one thing (a task, a calendar event, an issue) until it is done. `defineWatch` makes the contracts of `<worker>::<things>::on-event`, `::watch`, `::unwatch` and `::watch-status`, and of `::watch-look` behind them, which `src/contracts.ts` exports by name; `watching` serves them, given how to read the thing and what about it is news.

```ts
import { Effect, Schema } from "effect";
import { watching } from "iii-effect-adapters/watch";
import { defineWatch } from "iii-effect-adapters/watch-contract";

import { api, settings } from "./shop.ts";

export const orderWatch = defineWatch({
  called: "an order",
  doneWhen: "delivered or cancelled",
  kinds: "rescheduled, and at the end delivered or cancelled",
  prefix: "shop::orders",
  readWith: "shop::orders::get",
  snapshot: Schema.Struct({
    day: Schema.String,
    order_id: Schema.String,
    state: Schema.String,
  }),
  thing: Schema.Struct({ order_id: Schema.String }),
});

export const orderWatching = watching({
  contract: orderWatch,
  done: ({ state }) =>
    ["cancelled", "delivered"].includes(state) ? state : undefined,
  every: Effect.map(
    settings.get,
    ({ pollSeconds }) => `${pollSeconds} seconds` as const
  ),
  look: ({ order_id }) =>
    api.order(order_id).pipe(
      Effect.map((order) => ({
        snapshot: { day: order.day, order_id, state: order.state },
        version: order.updated_at,
      }))
    ),
  news: (told, now) => (told.day === now.day ? [] : ["rescheduled"]),
});
```

**What it guarantees**

- **The chat observes first, then watches.** It chooses a `watch_id`, observes `on-event` filtered on it (and on more, if it wants less), and calls `watch`, whose answer is the state now.
- **Only news is told:** what `news` or `done` names, compared with what the chat was last told. An event lists it in `items`, oldest first, also when it is one thing; the event itself has no `kind`. When only the watch ended, `items` is empty and `stopped_because` says why.
- **An item keeps its `event_id`** from the look that found it: in `watch-status`, in the event, when that is sent again, and over a restart. The same kind once more before it was told is another change, under another id. What was found stays news when the thing is done before it was told. No id is used twice, also not when a `watch_id` is used again. An event is written down before it goes out, so one whose answer was lost comes again as it was, at most five times; what changed meanwhile is the next event.
- **What happens while the chat does not observe waits,** the end included. An agent's observer usually delivers once and is gone until its turn ends. The news goes out as one event when the chat observes again, and the service is not asked meanwhile. Only an observer whose filter names the watch counts: one of every watch gets the events too, but never makes the chat's news count as told. Time the machine slept does not count as time alone, and coming back ends it.
- **News counts from the last look the chat had no news from.** Approved, taken back and approved again is told twice.
- **The chat's own change is no news** once it calls `watch` again with the same `watch_id`: the answer names it in `untold`, and it counts as told. Without that call it comes as an event, unless `news` can tell whose change it was.
- **`untold` is what was found and no event has told.** `watch-status` names it, also after the end; `watch` names it once, and then it counts as told. After `unwatch` there is none.
- **A `watch_id` nobody watches with** fails `watch-status` and `unwatch` with `WatchUnknown`, whose `code` is `watch_not_found`: by that a console tells it from a watch that could not be read.
- **`watch` with the id of an ended watch starts it again,** whatever ended it, with the new `expires_at`. Its answer names what was never told, and what changed since the last look. If the thing is done, nothing starts: the answer is `completed` with `stopped_because: "done"`, and no event follows.
- **A `watch_id` stays with its thing** until its record goes, a week after the end: `watch` with another thing fails with `WatchRefused`, since what the first watch never told would be lost.
- **`watch` writes nothing once 25 s have passed when its answer names something untold,** its wait for a look that is running included, and fails with `WatchUnreadable`: a caller that gave up after 30 s would never read that, and it would count as told. The next `watch` names it, under the same ids. With nothing to name it starts however long it took, so a slow service can still be watched.
- **It ends by itself,** with a last event: `done`, `expired` (`expires_at`, at most 30 days), `unreadable` (its account was removed, or 8 looks in a row that were answered and could not be read; a service that is down, silent or asks for time is waited for until `expires_at`), `no_progress` (10 events in a row that `progress` says led nowhere; without `progress` it never comes). Without one: `unwatched`, and any end after an hour alone. `limits` changes the numbers.
- One request per thing however many chats watch it, every `every` (never below 30 s), waiting longer after a failure and at least as long as the service asked, up to a day; `watch` too refuses to ask before that. With `quota: quotaPerAccount()`, one for all watches of a worker, that wait holds everything on the same account, since that is what a service counts by, and a held watch says so in `health.last_error`. `withAccount` names the account before the wait is looked up, asking connect alone; `pin` may ask the service. What was read longest ago is read first, so an account over its limit still has each thing read in its turn. A thing that breaks its worker's `look`, or does not answer within 30 s, fails alone; four things are read at once, and one thing never twice at a time.
- **A record goes with the account it reads.** `withAccount` answers the thing with its account named and whose that is (`{ owner: ownerOf(found), thing }`, `ownerOf` from `removed-accounts`); hand `kept`, which `watching` returns beside `layer`, to `forgetsRemoved`. Whoever still observes the watch gets a last event first (`unreadable`), and a record whose event the engine refused stays until it went out. Without an `owner` a record stays until the watch ends, and a week more.
- A restart loses nothing. A watch that ended is kept a week. A watch another version wrote and this one cannot read does not run: the worker says so in its log until `watch` is called again.

**What it does not**

- It does not see what came and went between two looks.
- A snapshot goes into answers, events and `state`, and names the thing in events: ids and states, never private text, nor an id that is an address. `thing` stays in the watch's own answers and `state`.
- A thing gone since the last look is `look`'s to say (`before` is there); one never found is a failure, and no watch starts. A new chat goes on from the newest look at the thing; when that says it is done, what the chat named is looked up once more, since another thing may have its name by now. Chats that watched the first one then follow the new one too, without being told.
- An event an observer filters away counts as told.
- `iii-permissions.yaml` has no rule for `on-event`: a deny would keep a chat from observing it, and being private keeps it from being called.

**What proves it**

- Proven only in tests (`tests/watch.test.ts` and the `tests/watch-*.test.ts` beside it): every line above, on a test clock with `state` in memory. Not yet run on a real engine.

**iii functions:** `state::get`, `state::list`, `state::compare-and-set`, `state::delete`, in the scope `watches/<worker>::<thing>`.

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
- Nothing retries `enqueue`: one that fails without an answer (`TIMEOUT`) may have been stored, and enqueueing it again can deliver it twice (the engine issues a new receipt id for each enqueue, and the queue worker does not drop a repeated one). A failed `define` may have been applied; sending the same config again is harmless.
- No delayed delivery, no dedup key; `standard` queues are unordered. The dead-letter queue keeps the payload but not the error.
- The journal is not fsynced: a crash of the queue worker keeps a message, a power loss may not.
- `define` replaces the whole definition for everyone: another config from any worker wins until the next define, and `consume` defines on every start. A definition cannot be deleted, and `define` must run before the first `enqueue` ever, which otherwise fails.
- The engine may add `_caller_worker_id` to an object payload; a `Schema.Struct` drops it, a schema that refuses extra keys would fail.

**What proves it**

- Proven on a real engine: `live/queue.ts`, only on a throwaway engine of the same version, since it leaves a queue definition: 20 messages enqueued before any consumer are each handled once it starts, and an always-failing one is retried, dead-lettered and discarded.
- Proven only in tests: an `enqueue` or `define` whose answer was lost; encoding and decoding through the contract's schema.
- Not done: dedup; delayed delivery; deleting a queue definition; an fsynced journal.

**iii functions:** `queue::define`; the SDK sends an enqueue action to the consumer function, which the configured `queue` worker processes. **Live script:** `live/queue.ts` needs the `queue` worker and leaves the queue definition `signalbox-live-queue` (every run reuses it), so it exits 2 unless `III_LIVE_ALLOW_RESIDUE=1`. Run one copy at a time.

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

For PostgreSQL use `sqlClient({ connection: "shop", dialect: "postgres" })` with a named postgres connection in the database worker. The worker owns the pool and credentials. Effect selects its `pg` dialect. Transactions can overlap at SERIALIZABLE isolation. Retry a serialization failure or deadlock at the whole transaction boundary.

Driver error reasons are selected by `inner_code`:

| Driver | `inner_code` | Effect reason |
| --- | --- | --- |
| SQLite | `SQLITE_CONSTRAINT_UNIQUE`, `SQLITE_CONSTRAINT_PRIMARYKEY` | `UniqueViolation`, with constraint `unknown` |
| SQLite | `SQLITE_CONSTRAINT_FOREIGNKEY`, `SQLITE_CONSTRAINT_NOTNULL`, `SQLITE_CONSTRAINT_CHECK`, `ConstraintViolation` | `ConstraintError` |
| SQLite | `READ_ONLY`, `PermissionDenied` | `AuthorizationError` |
| SQLite | `CannotOpen` | `ConnectionError` |
| SQLite | `DatabaseBusy`, `DatabaseLocked` | `LockTimeoutError` |
| PostgreSQL | `23505` | `UniqueViolation`, with constraint `unknown` |
| PostgreSQL | SQLSTATE class `23`, except `23505` | `ConstraintError` |
| PostgreSQL | class `28` | `AuthenticationError` |
| PostgreSQL | class `3D` | `ConnectionError` |
| PostgreSQL | `40P01` | `DeadlockError` |
| PostgreSQL | class `40`, including `40001`, except `40P01` | `SerializationError` |
| PostgreSQL | `42501` | `AuthorizationError` |
| PostgreSQL | `42P01` (undefined table), `42703` (undefined column): the store is not set up | `UnknownError` |
| PostgreSQL | class `42`, including `42601` and a bare `42`, except `42501`, `42P01`, `42703` | `SqlSyntaxError` |
| PostgreSQL | class `55` | `LockTimeoutError` |
| PostgreSQL | class `57` | `StatementTimeoutError` |
| MySQL | `1045`, `1251`, `1698` | `AuthenticationError` |
| MySQL | `1049`, `1129`, `1156` | `ConnectionError` |
| MySQL | `1130` | `AuthorizationError` |

Unrecognized driver codes produce `UnknownError`. A PostgreSQL pool network refusal without an `inner_code` produces `ConnectionError`.

`databaseCode(error)`, from `iii-effect-adapters/sql-client`, returns the `inner_code` the worker reported for a `SqlError` (thrown or in a transaction's result), or `undefined` when it reported none; it never reads message text.

- Tagged parameters bind whole numbers as int8, fractions as float8, booleans as boolean, strings as text, bigint as int8, Date as timestamptz and Uint8Array as bytea. Use bigint for exact integers beyond the JavaScript safe range.
- **SqlModel and record helpers need matching columns.** A string field needs a text-compatible column. An encoded UUID, timestamp or JSON document string cannot be assigned to a uuid, timestamptz or jsonb column with `sql.insert`, `sql.update` or `sql.in`. Use a tagged statement with an explicit cast, for example ``sql`WHERE id = ${id}::uuid```.
- For a JSONB column, pass the JavaScript object or array directly to `sql.insert`, for example `sql.insert({ body: document })`. PostgreSQL infers JSONB from the target column. A stringified document binds as text. If you already have encoded JSON, cast it explicitly with ``sql`INSERT INTO documents (body) VALUES (${encoded}::jsonb)```.
- Raw SQL bypasses those conversions. Number its placeholders as `$1`, `$2` and bind decimal strings as `$1::text::numeric` or `$1::text::bigint`. A string bound directly to a binary type in database 0.6.8 can change value silently.
- The worker returns bigint (including counts) and numeric as exact strings, JSONB as JSON and bytea as base64 (decoded on reads). Decode a count with `Schema.NumberFromString` only when its range is safe.
- Run Effect’s `Migrator.make({})({ loader: Migrator.fromRecord(steps), table: "shop_migrations" })` outside a transaction. Use a distinct table per store (the default is `effect_sql_migrations`) and append increasing IDs. PostgreSQL locks the table and commits all pending SQL and IDs together. A failed batch rolls both back. On startup, rerun the migrator to skip committed IDs and retry pending ones. A migration is recorded once and can run more than once, so keep external side effects out of it. Failures in a migration body carry the original error in `MigrationError.cause`.
- Match `SqlError.reason._tag` for statement errors. For an expected PostgreSQL duplicate, target its key with `ON CONFLICT (id) DO NOTHING RETURNING id` so other constraint failures still surface.
- Plain SELECT runs read-only outside a transaction. PostgreSQL SQLSTATE 25006 (for example, `nextval`) fails the read without replaying it. Run locking reads inside a transaction.

Options: `dialect` (default SQLite), `connection` (the worker's `db`; omitted, its sole connection or `primary`), `maxRows`, `statementTimeout`, `transactionTimeout` (30 seconds unless set, at most 5 minutes), `nested` (`"fail"` or `"join"`), `transformQueryNames`, `transformResultNames`, `waitAtStart`.

**What it guarantees**

- Reads (`SELECT`, `WITH … SELECT`, `VALUES`, `EXPLAIN`, `PRAGMA`) go to `database::query`, everything else to `database::execute`; only SQLite’s `READ_ONLY` refusal retries a read on `execute`.
- `withTransaction` is one worker transaction (`BEGIN IMMEDIATE` on SQLite), ended by commit on success and rollback on failure and on interruption; a rollback that fails is sent once more when the transaction's scope closes, and a transaction nothing ended rolls back at the worker's deadline. On an engine, the write after an interrupted transaction took 1 ms. On SQLite this client's transactions take turns.
- Errors are `SqlError`s with Effect's reasons from the driver's `inner_code` (see the mapping above), the `CallFailed` as cause. A plain write or a commit whose call got no answer fails with an `UnknownError` saying it may have been applied, which Effect does not mark retryable: read the data back and check before running it again.
- With `waitAtStart: "1 minute"` the layer waits up to that long for a database that cannot be reached yet, so a worker that makes its tables at its start may be started before the database worker. It asks with a read, again a second after each failure or five seconds without an answer, says in the log that it waits and when the database is there, and after that time goes on: the first real statement then fails as it would have. It waits for every failure Effect marks retryable, so a connection whose settings are wrong is reported that much later.
- `BLOB` columns come back as `Uint8Array`, columns declared `JSON` parsed. On SQLite a `bigint` within 2^53 is sent as a number, a larger one as decimal text; `maxRows` fails a read that would return more rows instead of cutting it. A 10,000-row select was read and decoded in about 20 ms.

**What it does not**

- **No savepoints:** `nested: "fail"` (default) fails an inner `withTransaction`; with `"join"` a failed inner level rolls back the whole transaction, even when the outer level catches the failure.
- **SQLite timeouts apply to the call.** `statementTimeout` fails the call here (a read with `StatementTimeoutError`, a write outside a transaction with `UnknownError`), but on SQLite the statement goes on in the worker and holds the write lock, so every writer on that database waits.
- No cursor: a select arrives as one message, and `.stream` replays it from memory. SQLite integers above 2^53 lose precision on read. Rows arrive as objects, so `.values` fails where columns share a name or a write returns more than one column. SQLite stores `Uint8Array` parameters as base64 text.
- `reserve` is not one session: temporary tables and `last_insert_rowid()` do not carry over, and a `PRAGMA` stays on whichever pooled connection ran it. `sql.batch` outside a transaction is not atomic.
- On SQLite only this client's transactions wait for each other. While one is open, plain writes, this client's included, and other clients wait at most SQLite's 5-second busy timeout, then fail with `LockTimeoutError`. `BeginTransaction` is ignored: every transaction is IMMEDIATE. A worker that dies mid-transaction holds the lock until its deadline; if the database worker dies, a commit in flight has an unknown outcome. Error messages are retained as details; driver codes determine the reason.
- **A begin whose answer was lost leaves a transaction nobody can end.** Its id came only in that answer, and the worker neither lists open transactions nor takes an id from the caller. It holds SQLite's write lock until its deadline (`transactionTimeout`, 30 seconds unless set), and every write on that database fails with `LockTimeoutError` until then. The begin fails with `StatementTimeoutError`, which Effect marks retryable; a retry succeeds once the deadline passed.

**What proves it**

- `live/postgres.ts` checks PostgreSQL bindings, migration rollback and retry, `UniqueViolation` with constraint `unknown`, syntax errors and rejection of nested transactions on an isolated engine. It creates and drops two tables with random names.
- `live/sql-client.ts` checks typed reads and writes, a SQLite `ConstraintError`, commit, rollback, an interrupted transaction, `Migrator`, `PersistedQueue` with a redelivery, and a 10,000-row read on an isolated engine.
- Proven only in tests: every lost answer (a plain write, a statement in a transaction, a commit, a begin) and a failed rollback; `statementTimeout` on a statement that hangs; `nested: "join"`; `.values` column order; `SqlModel`, `SqlSchema` and `Persistence.layerBackingSql` on the `node:sqlite` stand-in.
- Not done: MySQL; savepoints; a cursor for large results; stopping a statement in the worker; closing a transaction whose begin answer was lost.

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

**Changing a secret.** From `secrets` 0.2.7 on, `secrets::set`, `access`, `import` and `delete` of a secret that is not the caller's own take the manager token. Add `managerTokenField` to the function's input and spread `yield* presentManagerToken` (`iii-effect-adapters/secrets-manager`) into the payload. It asks `secrets::status` where the token is each time, reads only a small file named `manager.token`, and is empty for a `secrets` worker that announces none. Only a worker that acts for the person should use it; never log or return what it answers. Proven in tests, against stand-ins.

**iii functions:** `secrets::resolve`; `secrets::status` for the manager token. **Live script:** `live/secrets.ts` needs the `secrets` worker; it stores, grants, revokes and deletes a throwaway secret, and leaves nothing.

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
- The router's failures are `AiError` reasons a caller can branch and retry on: `RateLimitError` (retryable), `QuotaExhaustedError` (an account's usage limit, or that of every account behind a gateway, with `resetAt` when it is known), `AuthenticationError`, `InternalProviderError` (transient), `InvalidRequestError` (a refused request, an unknown model, a context overflow, and an engine with no `llm-router`, which is a configuration error and not retried), `NetworkError` for a call the engine could not make.
- A provider that refuses or filters its answer (Anthropic's `refusal`, OpenAI's `content_filter`, which the router reports as an ordinary end) finishes with `content-filter`. A tool call the provider gave no id is named by its place in the answer, so two calls of one function keep their own results.
- The finish part carries the router's `provider`, `model`, `costUsd` and `warnings` as `metadata.iii`; `gen_ai.response.model` and `gen_ai.provider.name` are on the generation's span.

**What it does not**

- **No forced tool on a stock router.** `toolChoice: "required"` or `{ tool }` fails with `InvalidRequestError`; `"none"` leaves the tools out; `oneOf` narrows them. A router whose `router::complete` request schema has `tool_choice` gets the choice sent, read once per layer.
- Usage is the final attempt's alone: tokens of attempts the router retried (`retried_usage`) are not in it. The router's `input` leaves cached tokens out, so it is `inputTokens.uncached`, and `inputTokens.total` adds the cache reads and writes to it.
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

### Wyoming speech

`wyoming(bytes)` from `iii-effect-adapters/wyoming` handles one complete [Home Assistant Wyoming](https://www.home-assistant.io/integrations/wyoming/) request as an Effect and returns an ordered array of [Wyoming frames](https://github.com/OHF-Voice/wyoming/tree/v1.11.0). It opens no socket. The caller supplies the bytes through the last request event, including `audio-stop` for transcription. Limit each request to 2 MiB, each JSON line and extra data block to 64 KiB, and each recording to 4,096 chunks.

- `describe` reads `voice::settings::get`. It lists configured final transcription languages and one voice per language with an engine-capable preset. Voice names are language tags. Configuration does not prove that a model is online.
- `transcribe` takes an advertised language and 16 kHz mono PCM16LE. It sends one inline WAV to `voice::transcribe` and returns the final transcript.
- `synthesize` sends up to 4,000 UTF-16 code units of plain text to `voice::speak`. When the request omits the voice, `voice::speak` handles language detection and defaults. It accepts canonical 44-byte-header mono PCM16LE WAV (`audio/wav`, 8–192 kHz, at most 16 MiB of base64) and returns raw samples in chunks after synthesis finishes.

**Proven only in tests.** [Synthetic exchanges](tests/wyoming.test.ts) use a stand-in voice worker. A worker without the speech settings and preset functions cannot serve these requests. Missing settings, failed calls and unsupported formats return an error without forwarding diagnostic text. The router normally requests MP3. A provider returning compressed audio needs a WAV-capable route for synthesis to work. The adapter never changes `tts.router.format`.

**Privacy.** A host worker should import `iii-effect/private` first to keep its invocation payloads out of SDK traces. Check tracing and transfer policy separately for downstream workers. The speech worker controls where text and audio go. Wyoming itself provides no authentication or encryption.

### EmbeddingModel and TranscriptionModel

`embeddingLayer({ model?, provider? })` is an `EmbeddingModel` over `router::embed`: requests made together go as one call. `transcriptionLayer({ model?, provider? })` is a `TranscriptionModel` over `router::transcribe`, audio sent as base64 bytes.

- Name the embedding `model`: without one the router picks the first provider that embeds, and vectors from two models are not comparable.
- No live transcription (`transcribeLive`): the router has none. A URL as audio fails with `InvalidUserInputError`. A segment the router sends without both times is left out of `segments` (the whole text is in `text`).
- Calls wait just past the router's own budgets: 310 s for a transcription, 35 s for an embedding batch.
- Proven only in tests, against a stand-in router. The engine the workers run on has no embedding or speech-to-text model behind its router (`router::embed` reaches a provider whose upstream answers 404; `router::models::list` with `modality: "stt"` is empty), so neither has run with a real model.

### Streaming transcription sessions

`iii-effect-adapters/transcription-session` runs a single utterance in one invocation. It exports schemas and a handler helper. It registers no functions and leaves the stock file transcription path unchanged.

- Pass `SessionInput` with two caller-created pipes. Send JSON messages with `send` to the writer for `audio`, and read `Update` messages from the reader for `writer_ref` **while the call runs**. Set the call timeout above the session budget. The SDK closes the streams when the handler returns.
- Choose `language` (`en` or `de`), `sample_rate` (16000 or 24000), `format` (`pcm16` or `opus`) and optionally a `cleanup` profile id. Send `{kind:"audio",seq,audio_base64}` starting at zero, increasing by one. Each packet is up to 200 ms of mono little-endian PCM16 or one raw Opus packet (up to 1,275 bytes, requires a session decoder). Finish with `{kind:"stop",seq}` at the next number and close the input. Missing stop, trailing data, bad sequence or an aborted stream fails the call.
- `transcribeSession(input, session)` opens a scoped recognizer. Its optional live pass reports tentative text or stable text through an absolute exclusive sample offset. Stable text includes its own spaces. Only the remaining PCM reaches the final pass. With no live pass the whole utterance must fit in the tail.
- Updates carry `{kind,segment,text}`. Replace a segment on `partial`, commit it on `final`, then replace the whole transcript on `closed`. Only accept a completed utterance after the call succeeds. Its result is just `{samples,segments}`.
- Limits are 15 seconds waiting for input, 15,000 audio packets, 300 seconds of audio, 30 seconds of uncommitted audio including the incoming packet, 100,000 UTF-16 code units of text and a six-minute call budget. Overflow fails without dropping audio. Interruption requests cancellation. The host owns releasing provider resources.

`iii-effect-adapters/nemo-transcription` builds the [NeMo-Speech.cpp 0.3.1](https://github.com/NVIDIA/NeMo-Speech.cpp/blob/v0.3.1/docs/api.md) live session update and a multipart WAV upload for the tail. Supply only active dictionary phrases ranked for the session language, up to 50 phrases and 600 characters including separators. These helpers do no network I/O or model installation.

`iii-effect-adapters/transcription-profile` resolves an exact profile id against the host's map. Supply the shared dictionary lookup as `replace`. It runs on the combined transcript before optional polishing. Only the profile can select a model, prompt and allowed context fields (selection, clipboard or screen, up to 16,384 UTF-16 code units each). A missing model service, typed failure, timeout or unusable answer leaves the dictionary result intact. An unknown profile or failed lookup fails the call. The source of the returned text does not measure model usage.

The host must disable trace payloads at every hop, keep text and audio out of events and logs, and authorize model use and context before dispatch. Stock router calls can retain payloads in traces. This adapter supplies no history or retry.

Run `pnpm --filter iii-effect-adapters live live/transcription-session.ts` on a scratch engine. On iii and SDK 0.28.0 two workers exchanged synthetic PCM and updates, with a partial before the second packet. The recognizer is a stand-in. Real recognition, Opus decoding and model clean-up are unverified.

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
- `approval-gate`'s own target, `approval::gate`, is asked through `approval::evaluate` instead, with `exact: true`, since the arguments are the ones it would get here (a hook after it can still rewrite them, as in the harness): the same decision, with no pending approval written that no turn could resume.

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

### DeviceNotice

A warning to the person's own device through the queue of the `notify` worker, for a worker that looks again and again. It is no Effect module's adapter: it is the one step every such worker needs, so that none of them writes to the person's chat where no device is set up.

```ts
import { Effect } from "effect";
import {
  deviceTakesNotices,
  noticeToDevice,
} from "iii-effect-adapters/device-notice";

export const warn = Effect.gen(function* () {
  if (!(yield* deviceTakesNotices)) {
    return false;
  }
  return yield* noticeToDevice({
    body: "120 of 3,000 left.",
    deliveryId: "limit-7f3a",
    title: "Search is nearly out of credits",
    urgency: "normal",
  });
});
```

- `deviceTakesNotices` is true only when `notify::status` answers `device: true`. A queue that is missing, silent or hands on to a chat is none.
- `noticeToDevice` answers whether the queue has the notice from here on: it was accepted, waits for a retry of the queue's own, or may have been delivered. `false` means the same notice may be handed over again **under the same `deliveryId`**, which the queue sends once at most. Keep the id before the first try.
- Text only: no link, no address, a title on one line. The device shows it on a locked screen too, so whose account it is goes into `details`, which stay in iii.
- `takingBack()` gives one look its way to take notices back, `yield* takeBack(deliveryId)`, once what they said is over: iii stops showing the notice and the queue asks the device to drop it. `false` means it was not taken back: ask again at the next look. After one that failed the rest of that look answers `false` unasked. Write down that the notice is over before you ask: after a restart in between, a record that still says it was told would keep the next one back.
- A test takes the queue's stand-in from `iii-effect-adapters/testing/device-notice`.

_Proven only in tests._ **iii functions:** `notify::status`, `notify::send`, `notify::withdraw`.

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
| `src/device-notice.ts` | `deviceTakesNotices`, `noticeToDevice`, `takingBack`: a warning to the person's device through notify's queue, and taking it back |
| `src/key-value-store.ts` | `KeyValueStore` on one state scope |
| `src/rate-limiter-store.ts` | `RateLimiterStore` on state: fixed window and token bucket |
| `src/lock.ts` | `withLock` and `LockTimeout`: a lease claim in state |
| `src/schedule.ts` | `schedule`: a job observing `cron::on-tick`, with `overlap` and `manual` |
| `src/cron-expression.ts` | `Cron` to iii's expression, the superset guard, `cronForInterval`; re-exported by `schedule` |
| `src/changes.ts` | `changes`, `PollFailed`: a service's changes as an event, polled while observed |
| `src/queue.ts` | `defineQueue`, `QueueConfig` and the `queue::define` contract |
| `src/stream.ts` | `IIIStream`, `toIIIStream`, `fromIIIStream`, `StreamFailed` |
| `src/metrics.ts` | `layer`: Effect's metric registry read into the SDK's meter |
| `src/sql-client.ts` | `SqlClient`: options, `make`, `layer` |
| `src/sql-connection.ts` | Where each statement goes, read or write, plain or in a transaction; how a transaction ends, an unanswered commit included |
| `src/database.ts` | The `database` worker's contracts, its wire forms, its errors as `SqlError` |
| `src/storage-error.ts` | `storageError`, `isNotInStorage`: the `storage` worker's own code in a failed call, for a worker that calls `storage::*` |
| `src/config.ts` | `layer(settings)`: a `ConfigProvider` over a worker's settings |
| `src/secrets.ts` | `resolveSecret` and `SecretUnavailable` |
| `src/secrets-manager.ts` | `presentManagerToken` and `managerTokenField`: the proof that a change to a secret is made for the person |
| `src/manager-token.ts` | The rules behind it, without Effect: where the token may be read, and which functions take it |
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

## PostgreSQL generation leases

Use `iii-effect-adapters/generation` with one PostgreSQL writer and the same Effect SqlClient throughout a transaction. Give each task a fresh random owner id before starting any workers. The supervisor runs `createLeaseTable` and `acquire(pool, owner, ttlMs)`. A worker can call `lookup(pool, owner)` with **its own** task id. Keep the returned token for that lifetime. These are coordination ids, never credentials. Restrict access to trusted processes.

- `renew(token, ttlMs)` extends a live lease. `release(token)` expires it. Never truncate or delete rows. Each takeover increments the generation.
- `fenced(token, effect)` checks ownership before and after a short transaction. In an existing transaction use `check(token)` on that transaction's client. The shared row lock excludes replacement through commit. Keep the transaction shorter than the renewal interval. A lock blocks heartbeats too.
- For an external call with a timeout, use `heldFor(token, ms)` instead of `check`: it refuses unless the lease lasts at least `ms` more on the database's clock, so ask for the timeout plus the time the check itself may take. `release` ends that promise early; keep the call inside the runtime's `run`, which a planned drain waits for.
- Also check immediately before each external dispatch. Pause on any error, including an unknown commit result. SQL cannot recall a request already sent or prevent a pause between a check and a send. Use enforcement at the recipient when available, otherwise reconcile uncertain outcomes before trying again. After a database restore, retire old tasks before admitting any calls. Restoring an older generation cannot fence a surviving owner.

`live/generation.ts` exercises concurrent acquisition, stale owners, `heldFor` and rollback with a disposable PostgreSQL instance. Give it an empty postgres database on a random loopback port via `LEASE_TEST_PORT` and its disposable password in `LEASE_TEST_PASSWORD`. It leaves the test tables in that instance.

### Admission and drain

Run `startRuntime({pool, owner, ttlMs, renewMs, drainMs, recover, probe})` from `iii-effect-adapters/pool-runtime` in a scope lasting the life of one task, outside any transaction. Choose a renewal interval no longer than one third of the lease. Supply two Effects as callbacks taking the generation.

- `recover` restores the vault references, validates durable state and reconciles pending work. Fail startup if any required step fails. Bind the listener only once startup succeeds. Keep background jobs behind their own check of this task's token.
- `probe` checks the dependencies and verified egress route on each admission. Return false when uncertain. Serve `ready` for readiness and use `run(effect)` around each admitted operation through stream completion. Use interruptible operations and propagate cancellation to transports. A caller that wants to know which check refused its `run` provides `RefusedBy`, and `probe` can name its own check there first.
- `fresh()` is a synchronous check for stale output. It becomes false when the runtime stops or when `ttlMs - renewMs` has elapsed on the monotonic clock since the start of the last successful acquisition or renewal. This leaves one renewal interval as a margin. A true result cannot authorize work. Use `run` for admission and check the lease before dispatch.
- On a planned stop, call `drain` before tearing down transports. Scope close also drains. Admission closes immediately, unless there is an optional `beforeClose` Effect: after successful recovery it runs first, with admission still open, for work that needs `run` to finish. It spends the same `drainMs`, so bound it yourself, well below that. Admission closes when it ends, fails or is interrupted, and at once on a fault. After successful recovery, an optional `beforeRelease` Effect runs when all tracked calls finish. Fence every write and keep external actions out of the hook. A fault skips the hook. A failed heartbeat interrupts work immediately. Exit when `stopped` completes. The next task starts with a fresh owner id. Do not restart a lost instance in place or retry an interrupted stream.
- Release updates the matching live owner and generation inside a transaction. The writer stops confirming the lease while it still holds the row lock, before another session can see the expiry. After recovery, a missed match reports `lease_lost`. A failed, timed-out or unanswered release reports `release_unconfirmed` through `onLeaseFault`. In either case the runtime stops and never retries the release.
- By default, active calls and maintenance share `drainMs`. A call still running at the deadline is interrupted and the lease expires naturally. If all calls finish normally, failed or timed-out maintenance still permits a release attempt of up to `renewMs`. Cancellation requests do not wait for hook cleanup.
- With a `confirmSettled` Effect, a recovered hook and at least 5000 ms of drain time, set aside five units of `min(1000, floor(drainMs / 25))` milliseconds. Interrupt remaining calls when that reserve begins. Settlement and maintenance have until the last unit, which is for release, capped at `renewMs`. At 90 seconds, calls have 85 seconds, settlement and maintenance have four more, and release has one. Shorter drains below the threshold keep the default behavior.
- Use `run(effect, "settles")` only when cancellation waits for all necessary settlement and faults the runtime on uncertainty. Keep ordinary `run(effect)` for external writes such as a vault swap. After a forced cut, release requires that every interrupted call used `"settles"`, every call finished, and both `beforeRelease` and the subsequent fenced `confirmSettled` check succeeded in time. Otherwise leave the lease to expire. A timed-out transaction may still finish under its generation fence.
- If a write may have committed and you cannot establish its outcome, run `fault` **inside** the operation passed to `run`, before it returns or fails. This stops admission and the heartbeat, interrupts tracked work and leaves the lease to expire even if a drain is waiting. An ordinary failure alone lets the owner keep serving. A fault cannot retract a renewal or release already sent to PostgreSQL. A successor must acquire the lease and reconcile the write.
- `startRuntime` returns a `StartedPoolRuntime` with these controls. Its synchronous `isStopped()` stays false while a planned drain waits for active work. Use `ready` to check admission. Use `look` for a status answer: it checks the same things, but reads the lease without a lock (`lookAtLease` from `iii-effect-adapters/lease-look`), so it does not wait while the database is slow to commit. It may not let anything through.

### Private SOCKS connections

`serveEgress({socket, route, port, exits, hosts, check})` from `iii-effect-adapters/pool-egress` serves a Unix socket in a fresh private directory. Give it a named Tailscale egress route and its loopback SOCKS port, an `exits` map from each permitted exit name to the IP addresses expected for it, exact lowercase destination names in `hosts`, and an Effect checking the caller's lease. Configure the worker's `expect_addresses` and route probes. Lock the route (`III_TAILSCALE_LOCK_ROUTES=443` in the worker's environment, or `locked` and `ports` in its settings), so that the kernel keeps its program from connecting past the exit. Its status must include the lock, the held listener, exit in use and change time. Verification must prove the address against that list and report a different direct address. Missing fields, an unverified route and a failed lease check close admission.

One background task makes that proof, however many connections and readiness checks there are. They only read it:

- It asks for the route's status every second and has the check page fetched about every five. While a fetch has no answer or brought none, the next one starts after three seconds, with at most three open for one line. So two lost fetches in a row refuse nobody. A line that has come back may ask once ahead of that.
- A proof belongs to one exit and one `since` and counts for 15 seconds from the start of its fetch, on the monotonic clock, which stands still while a machine is suspended. A wrong address, the machine's own, an answer about another exit or route, or any status that is not up ends it at once, whoever saw it. A fetch from before that proves nothing after it. A page that gives no address neither ends nor extends it, and a status call without an answer refuses only its caller.
- Every connection asks for the status and the lease before and after it reaches the gate, and both times the same proof must stand. Without one it waits up to 15 seconds and readiness up to four, unless the last fetch already found something wrong or away. Then both refuse at once. Neither starts a fetch.

**What this leaves open:** if an exit's address changes while its line stays up, new connections go on through it until a fetch sees the new address. That is usually within six seconds, and 15 at most if the page does not answer either. It can take longer where the exit has two internet lines and the worker's own connection to the page stays on the old one. A worker that is wrong about its own route is noticed in the same time. Until then only network isolation prevents a direct connection.

Use the returned `ready` Effect in the service's readiness probe. The socket accepts SOCKS5 without authentication, domain CONNECT only, port 443. It forwards the name unchanged through the worker's gate after checking the route and lease again. Restrict socket access with filesystem permissions. The bridge neither terminates TLS nor inspects requests in an established tunnel. Check ownership on every application request too. The worker controls the route's DNS resolution and closes connections when it goes down. A client needs independent network isolation to prevent direct calls.

## Managed PostgreSQL sessions

Use `managedSession(PgClient, budgetMs, options)` from `iii-effect-adapters/managed-postgres` for one sequential job that owns a physical connection. Pass the worker's pinned `PgClient` and its connection timeout and startup parameters. The layer opens the session when it is built. Give each independent run its own layer scope.

A standalone statement or outer transaction gets one deadline. Nested savepoints and transaction cleanup share it. Expiry closes the driver session even if the transaction cannot be interrupted. The old client stays closed so a checked login cannot silently reconnect. A lost COMMIT reply is uncertain. Do not retry a write on that basis. Use a separate client for concurrent work.

## Private SQL calls

Use `privateSql(effect)` from `iii-effect-adapters/private-sql` around the entire database operation, including provision of a private driver layer. This scope disables Effect span creation, loggers and error reporters for the operation. It maps driver failures to a new `PrivateSqlError` and hides defects and combined failures. Interruption still interrupts. A single typed domain failure passes through, so make it safe at its source. Keep explicit logging, other telemetry, detached work and network calls outside this scope. A caller must still protect the successful result.

`privateTransaction(effect)` runs one database-only transaction. Do not nest it, add after-commit actions or catch driver errors inside it. A deadlock or serialization failure in the body with successful cleanup reports `reason: "conflict"` and `outcome: "rolled_back"`. Only that pair permits considering a retry of the whole database transaction. Reconcile an `uncertain` outcome before repeating a write. Neither helper retries.

These helpers cannot change what a server records. Validate input before binding, avoid passing sensitive values to SQL, and handle expected conflicts in the statement itself. Treat database diagnostics as sensitive. Run `live/private-sql.ts` with the same disposable PostgreSQL settings as `live/generation.ts` to exercise deferred commit failure, serialization failure, session loss and reconnect.
