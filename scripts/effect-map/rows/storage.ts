import type { Area } from "../types.ts";

const adapters = "packages/iii-effect-adapters";

export const area: Area = {
  title: "Storage and persistence",
  rows: [
    {
      id: "keyvaluestore-toschemastore-prefix",
      capability: "`KeyValueStore` (every method), `toSchemaStore`, `prefix`",
      onIii:
        "One store is one `state` scope that every worker can read. `modify` is atomic per key through compare-and-set.",
      backedBy:
        "`state::get`, `state::set`, `state::delete`, `state::list_keys`, `state::compare-and-set`",
      adapter: "`iii-effect-adapters/key-value-store` `layer({ scope })`",
      status: "adapter",
      evidence: {
        engine: [`${adapters}/live/key-value-store.ts`],
        test: [`${adapters}/tests/key-value-store.test.ts`],
      },
    },
    {
      id: "persistence-with-timetolive",
      capability:
        "`Persistence` (`layerKvs`, `layerBackingKvs`) with `timeToLive`",
      onIii:
        "Entries are JSON strings `[exit, expires]` under `storeId:` in the scope. Expiry is checked by the reader, which deletes an expired entry when it reads it; an entry nobody reads again stays. A `timeToLive` of zero writes nothing.",
      backedBy: "as `KeyValueStore`",
      adapter: "none beyond the `KeyValueStore` adapter",
      status: "works",
      evidence: {
        engine: [`${adapters}/live/key-value-store.ts`],
        test: [`${adapters}/tests/map-storage-persistence.test.ts`],
        source: ["effect/src/persistence/Persistence.ts"],
        note: "Expiry on `TestClock` over the in-memory state worker; the live run writes with a time to live and does not wait it out",
      },
    },
    {
      id: "persistedcache-make",
      capability: "`PersistedCache.make`",
      onIii:
        "An in-memory cache in front of `Persistence`, shared across processes and restarts.",
      backedBy: "as `KeyValueStore`",
      adapter: "none beyond the `KeyValueStore` adapter",
      status: "works",
      evidence: {
        engine: [`${adapters}/live/key-value-store.ts`],
        test: [`${adapters}/tests/key-value-store.test.ts`],
      },
    },
    {
      id: "persistence-layerredis-redis",
      capability: "`Persistence.layerRedis`, `Redis`",
      onIii:
        "`Redis` is a connection that sends commands, subscribes to channels and runs Lua. iii offers none of that to a worker: its `state` worker can keep its data in Redis, behind `state::*` only, and `state` covers the key-value part.",
      backedBy: "nothing",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        source: [
          "effect/src/persistence/Redis.ts",
          "effect/src/persistence/Persistence.ts",
        ],
        note: "The `state` worker's `redis` adapter was read in its 0.23.5 source and its settings",
      },
    },
    {
      id: "ratelimiter-with-ratelimiterstore",
      capability:
        "`RateLimiter` with `RateLimiterStore` (fixed window, token bucket)",
      onIii:
        "Counters shared by every worker, one key per limiter key, changed by compare-and-set.",
      backedBy: "`state::get`, `state::compare-and-set`",
      adapter: "`iii-effect-adapters/rate-limiter-store` `layer({ scope })`",
      status: "adapter",
      evidence: {
        engine: [`${adapters}/live/rate-limiter-store.ts`],
        test: [`${adapters}/tests/rate-limiter-store.test.ts`],
      },
    },
    {
      id: "adaptive-limiting-used-by-httpclient-withratelimiter",
      capability:
        "Adaptive limiting (`adaptiveConsume`, `adaptiveFeedback`), used by `HttpClient.withRateLimiter`",
      onIii:
        "The same compare-and-set loop around Effect's own state machine. Today it fails with `RateLimitStoreError`.",
      backedBy: "`state::get`, `state::compare-and-set`",
      adapter: "`iii-effect-adapters/rate-limiter-store`",
      status: "designed",
      evidence: {
        test: [`${adapters}/tests/rate-limiter-store.test.ts`],
        source: [
          `${adapters}/src/rate-limiter-store.ts`,
          "effect/src/persistence/RateLimiter.ts",
        ],
        note: "The test shows the failure; the design is not built",
      },
    },
    {
      id: "semaphore-partitionedsemaphore-across-workers",
      capability: "`Semaphore`, `PartitionedSemaphore` across workers",
      onIii:
        "A claim `{ holder, until }` taken by compare-and-set and released only by its holder. Inside one function an in-memory `Semaphore` is enough, because the engine gives a function one host.",
      backedBy: "`state::compare-and-set`",
      adapter:
        "`iii-effect-adapters/lock` `withLock(key, { scope, lease, timeout })`",
      status: "adapter",
      evidence: {
        engine: [`${adapters}/live/lock.ts`],
        test: [`${adapters}/tests/lock.test.ts`],
      },
    },
    {
      id: "persistedqueue-on-state",
      capability:
        "`PersistedQueue` (`offer` with `id`, `delay`, `deduplicate`, then `take`) on `state`",
      onIii:
        "One record per element, claimed by compare-and-set with a renewed lock and settled when the take's scope closes.",
      backedBy:
        "`state::list`, `state::get`, `state::compare-and-set`, `state::delete`",
      adapter: "a `PersistedQueueStore` layer",
      status: "designed",
      evidence: {
        source: ["effect/src/persistence/PersistedQueue.ts"],
        unverified:
          "no store on `state` is in this repository; its three operations (`offer` with an id, a delay and de-duplication, a scoped `take`, `cleanup`) were read in Effect, not built",
      },
    },
    {
      id: "persistedqueue-on-iii-s-queue-worker",
      capability: "`PersistedQueue` on iii's `queue` worker",
      onIii:
        "The queue pushes to a function and has no pull, no delay and no de-duplication. Use `defineQueue`, or `PersistedQueue.layerStoreSql`.",
      backedBy: "`iii::durable::publish`, `queue::on-message`",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        source: [
          "effect/src/persistence/PersistedQueue.ts",
          `${adapters}/src/queue.ts`,
        ],
        note: "Read in iii's queue worker 0.22.6: delivery only to observers of `queue::on-message`, `queue::define` and `engine::queue::enqueue` refuse unknown fields such as a delay, and the receipt id is never checked for repeats",
      },
    },
    {
      id: "circuitbreaker-with-a-shared-circuitbreakerstore",
      capability: "`CircuitBreaker` with a shared `CircuitBreakerStore`",
      onIii:
        "Effect's store is three operations: `admit` (scoped), `record` (with a generation) and `state`. On `state` that is breaker state per key with a generation and a probe lease, each step one compare-and-set. Effect's memory store keeps a breaker per process.",
      backedBy: "`state::get`, `state::compare-and-set`",
      adapter: "a `CircuitBreakerStore` layer",
      status: "designed",
      evidence: {
        test: [`${adapters}/tests/map-storage-persistence.test.ts`],
        source: ["effect/src/persistence/CircuitBreaker.ts"],
        note: "The test shows the memory store tripping in one worker and not another; no store on `state` is built",
      },
    },
    {
      id: "cache-scopedcache-effect-cachedwithttl-rcmap",
      capability: "`Cache`, `ScopedCache`, `Effect.cachedWithTTL`, `RcMap`",
      onIii:
        "Per process: built in a worker's layer, one is shared by its invocations and by nobody else, and a restart starts it empty. A cache shared by workers goes through `PersistedCache`, whose expiry the reader checks, since `state` has none.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        test: [`${adapters}/tests/map-storage-persistence.test.ts`],
        source: [
          "effect/src/Cache.ts",
          "effect/src/ScopedCache.ts",
          "effect/src/RcMap.ts",
        ],
        unverified: "`ScopedCache` was read, not run",
      },
    },
    {
      id: "stm-across-workers",
      capability: "STM (`TxRef`, `TxQueue`, `TxHashMap`) across workers",
      onIii:
        "`state` has one atomic step on one key and no transaction across keys: a change to two keys is two steps, and a reader between them sees it half done.",
      backedBy: "`state::compare-and-set`, `state::update`",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        test: [`${adapters}/tests/map-storage-persistence.test.ts`],
        source: ["effect/src/TxRef.ts"],
        note: "Read in iii's state worker 0.23.5: no batch, transaction or multi-key function; `state::update` applies its operations to one key",
      },
    },
    {
      id: "filesystem-over-the-engine-s-object",
      capability: "`FileSystem` over the engine's object storage",
      onIii:
        "`storage` is an object store: bucket and key, base64 bodies up to 10 MiB (or byte ranges), presigned URLs for more, copy and delete, no rename, no directories, no stream over iii. A worker calls `storage::*` through contracts, as `media` does.",
      backedBy:
        "`storage::putObject`, `storage::getObject`, `storage::headObject`, `storage::listObjects`, `storage::copyObject`, `storage::deleteObject`",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        source: ["effect/src/FileSystem.ts", "workers/media/src/storage.ts"],
        note: "Read in iii's storage worker 0.2.8, which adds `storage::copyObject`; the engine the workers run on lists it",
      },
    },
  ],
};
