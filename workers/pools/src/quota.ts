import { Worker } from "node:worker_threads";

import { Deferred, Effect, Logger, Queue, References, Schema } from "effect";
import { quotaInput } from "gateway/managed";
import type {
  ManagedService,
  PoolService,
  QuotaInput,
  QuotaSignal,
} from "gateway/managed";

import { isChallenge, seesSampler } from "./quota-database.ts";
import type { Challenge } from "./quota-database.ts";
import { serveRenewals } from "./quota-renewals.ts";

const messages = {
  current: "",
  waiting: "",
  sampling: "",
  snapshot_not_ready: "Quota snapshot is not ready yet.",
  snapshot_disabled_or_unavailable:
    "Check POOL_PROXY_SNAPSHOT=1, completion of the first round and the 8 MiB snapshot limit.",
  lease_short: "Quota sampling needs at least five seconds left on the lease.",
  recorded: "",
  expires_soon:
    "Expected inventory expires soon. Review and replace the declaration.",
  expired: "Expected inventory expired. Review and replace the declaration.",
  not_yet_valid: "Expected inventory is not yet valid. Check its start time.",
  invalid: "Check the expected inventory file, format and permissions.",
  inventory_unavailable:
    "Quota unavailable. Check the declaration, policy and proxy inventory.",
  schema_invalid:
    "Quota sampling requires the pool tables in the public schema alone.",
  history_unavailable:
    "Check Watch history, its alias file and grants before restarting.",
  capture_unconfirmed:
    "Quota capture unconfirmed. Check the database and lease. Do not retry.",
  database_unavailable:
    "Check POOLS_SAMPLER_DATABASE_URL_FILE and the pool_sampler login.",
  database_mismatch:
    "Cannot verify that pool_sampler and pool_writer reach the same database.",
  renewal_too_short: "Quota sampling requires POOL_RENEW_MS of at least 5000.",
  thread_stopped: "Quota sampler stopped. Restarting after a delay.",
} satisfies Record<
  QuotaSignal | "thread_stopped" | "renewal_too_short",
  string
>;

const warn = (state: keyof typeof messages) => {
  if (!Object.hasOwn(messages, state) || !messages[state]) {
    return;
  }
  Effect.runSync(
    Effect.logWarning(messages[state]).pipe(
      Effect.provideService(References.CurrentLogAnnotations, {
        quotaSampling: state,
      }),
      Effect.provideService(References.CurrentLogSpans, []),
      Effect.provideService(
        References.CurrentLoggers,
        new Set([Logger.defaultLogger])
      )
    )
  );
};

export const spawnQuota = (entry: URL, input: QuotaInput, alias: string) =>
  new Worker(entry, {
    execArgv: [],
    env: { POOL_NAME: input.pool, POOL_WATCH_ALIAS_FILE: alias },
    workerData: input,
    resourceLimits: { maxOldGenerationSizeMb: 256 },
  });

type QuotaConfirmation = BigInt64Array<SharedArrayBuffer>;

const isQuotaConfirmation = (value: unknown): value is QuotaConfirmation =>
  value instanceof BigInt64Array &&
  value.length === 1 &&
  value.buffer instanceof SharedArrayBuffer;

export const isQuotaInput = Schema.is(
  Schema.Struct({
    token: Schema.Struct({
      pool: Schema.String,
      owner: Schema.String,
      generation: Schema.Int,
    }),
    pool: Schema.String,
    slots: Schema.Array(
      Schema.Struct({
        account: Schema.String,
        provider: Schema.String,
        service: Schema.Boolean,
        inactive: Schema.Boolean,
      })
    ).pipe(Schema.mutable),
    maxAgeMs: Schema.Int,
    maxWaitMs: Schema.Int,
    maxQueue: Schema.Int,
    pinMs: Schema.Int,
    file: Schema.String,
    databaseFile: Schema.String,
    key: Schema.String,
    credentials: Schema.String,
    proxySocket: Schema.String,
    confirmation: Schema.optionalKey(Schema.declare(isQuotaConfirmation)),
  })
);

type Progress = "waiting" | "sampling" | "exited";

// PostgreSQL cannot time out a reply lost on the wire. Keep the deadline
// outside the sampler, including while it opens or closes its connection.
export const awaitQuotaExit = (progress: Queue.Dequeue<Progress>) =>
  Effect.gen(function* monitorQuota() {
    let deadline = 30_000;
    let started = false;
    while (true) {
      const failure: "database_unavailable" | "capture_unconfirmed" = started
        ? "capture_unconfirmed"
        : "database_unavailable";
      const phase = yield* Queue.take(progress).pipe(
        Effect.timeout(deadline),
        Effect.mapError(() => failure)
      );
      if (phase === "exited") {
        return;
      }
      started = true;
      deadline = phase === "waiting" ? 90_000 : 30_000;
    }
  });

// Cleanup belongs to this observation alone. No request, seal or release
// waits for the thread to unwind a blocked proxy read.
const supervise = (
  spawn: () => Worker,
  input: QuotaInput,
  fresh: () => boolean
) =>
  Effect.scoped(
    Effect.gen(function* superviseThread() {
      const challenge = yield* Deferred.make<Challenge>();
      const progress = yield* Queue.unbounded<Progress>();
      const thread = yield* Effect.acquireRelease(Effect.try(spawn), (worker) =>
        Effect.promise(async () => {
          await worker.terminate();
        })
      );
      thread.on("message", (message: QuotaSignal | Challenge) => {
        if (message === "waiting" || message === "sampling") {
          Queue.offerUnsafe(progress, message);
        } else if (isChallenge(message)) {
          Deferred.doneUnsafe(challenge, Effect.succeed(message));
        } else if (
          Schema.is(Schema.String)(message) &&
          Object.hasOwn(messages, message)
        ) {
          warn(message);
        }
      });
      thread.once("error", () => {
        thread.unref();
      });
      thread.once("exit", () => {
        Queue.offerUnsafe(progress, "exited");
      });
      yield* Effect.forkChild(
        Effect.gen(function* confirmDatabase() {
          const request = yield* Deferred.await(challenge);
          const shared = yield* seesSampler(request);
          thread.postMessage(shared, []);
          if (shared) {
            return yield* serveRenewals(thread, input, fresh);
          }
        })
      );
      yield* awaitQuotaExit(progress).pipe(
        Effect.tapError((state) =>
          Effect.sync(() => {
            warn(state);
          })
        )
      );
    })
  ).pipe(Effect.ignore);

export const withQuota =
  (service: ManagedService, entry: URL): PoolService =>
  (owner, config) =>
    Effect.gen(function* observe() {
      if (config.expectedInventoryFile === undefined) {
        return yield* service(owner, config);
      }
      // A capture can hold a shared lease lock for up to three seconds.
      // Leave room for the heartbeat, whose deadline is one renewal.
      if (config.renewMs < 5000) {
        warn("renewal_too_short");
        return yield* service(owner, config);
      }
      const alias = config.watchAliasFile;
      if (alias === undefined || alias === "") {
        warn("history_unavailable");
        return yield* service(owner, config);
      }
      if (
        config.samplerDatabaseFile === undefined ||
        config.samplerDatabaseFile === ""
      ) {
        warn("database_unavailable");
        return yield* service(owner, config);
      }
      const data = quotaInput(config, owner.token, owner.confirmation);
      yield* Effect.forkChild(service(owner, config));
      while (!owner.isStopped()) {
        if (owner.fresh()) {
          yield* supervise(
            () => spawnQuota(entry, data, alias),
            data,
            owner.fresh
          );
          if (!owner.isStopped()) {
            warn("thread_stopped");
          }
        }
        // A replacement computes its first future slot afresh.
        yield* Effect.sleep(15_000);
      }
    });
