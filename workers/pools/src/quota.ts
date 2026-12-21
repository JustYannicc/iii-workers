import { Worker } from "node:worker_threads";

import { Deferred, Effect, Queue, Schema } from "effect";
import { quotaInput, quotaSignals, WriterSignals } from "gateway/managed";
import type {
  ManagedService,
  PoolService,
  QuotaInput,
  QuotaSignal,
  WriterCondition,
} from "gateway/managed";

import { isChallenge, seesSampler } from "./quota-database.ts";
import type { Challenge } from "./quota-database.ts";
import { serveRenewals } from "./quota-renewals.ts";
import { warn } from "./quota-warnings.ts";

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
type QuotaTimeout =
  | "sampler_startup_timeout"
  | "sampler_tick_timeout"
  | "sampler_capture_timeout";

const timeouts = {
  startup: "sampler_startup_timeout",
  waiting: "sampler_tick_timeout",
  sampling: "sampler_capture_timeout",
} as const;
const isQuotaSignal = Schema.is(Schema.Literals(quotaSignals));

// PostgreSQL cannot time out a reply lost on the wire. Keep the deadline
// outside the sampler, including while it opens or closes its connection.
export const awaitQuotaExit = (progress: Queue.Dequeue<Progress>) =>
  Effect.gen(function* monitorQuota() {
    let deadline = 30_000;
    let phase: "startup" | "waiting" | "sampling" = "startup";
    while (true) {
      const timeout: QuotaTimeout = timeouts[phase];
      const next: Progress = yield* Queue.take(progress).pipe(
        Effect.timeout(deadline),
        Effect.mapError((): QuotaTimeout => timeout)
      );
      if (next === "exited") {
        return;
      }
      phase = next;
      deadline = next === "waiting" ? 90_000 : 30_000;
      // waiting proves startup has completed. sampling distinguishes an
      // in-flight capture from the ordinary wait for the next minute.
    }
  });

// Cleanup belongs to this observation alone. No request, seal or release
// waits for the thread to unwind a blocked proxy read.
interface SuperviseDependencies<R> {
  readonly confirm: (challenge: Challenge) => Effect.Effect<boolean, never, R>;
  readonly renewals: (thread: Worker) => Effect.Effect<void, unknown, R>;
}

export const superviseQuota = <R>(
  spawn: () => Worker,
  firstChild: boolean,
  record: (code: WriterCondition) => void,
  dependencies: SuperviseDependencies<R>
) =>
  Effect.gen(function* supervise() {
    let verifiedWaiting = false;
    let targetVerified = false;
    let retired = false;
    const result = yield* Effect.result(
      Effect.scoped(
        Effect.gen(function* superviseThread() {
          const challenge = yield* Deferred.make<Challenge>();
          const progress = yield* Queue.unbounded<Progress>();
          const thread = yield* Effect.acquireRelease(
            Effect.try({
              try: spawn,
              catch: () => "sampler_spawn_failed" as const,
            }).pipe(
              Effect.tapError((failure) =>
                Effect.sync(() => {
                  record(failure);
                  warn(failure);
                })
              )
            ),
            (worker) =>
              Effect.promise(async () => {
                retired = true;
                await worker.terminate();
              })
          );
          thread.on("message", (message: QuotaSignal | Challenge) => {
            if (retired) {
              return;
            }
            if (message === "waiting" || message === "sampling") {
              if (!targetVerified) {
                return;
              }
              Queue.offerUnsafe(progress, message);
              if (message === "waiting") {
                if (!verifiedWaiting) {
                  verifiedWaiting = true;
                  record(firstChild ? "sampler_started" : "sampler_restarted");
                }
                record("sampler_waiting");
              } else {
                record("sampler_sampling");
              }
            } else if (isChallenge(message)) {
              Deferred.doneUnsafe(challenge, Effect.succeed(message));
            } else if (isQuotaSignal(message)) {
              record(message);
              warn(message);
            }
          });
          thread.once("error", () => {
            thread.unref();
          });
          thread.once("exit", () => {
            if (!retired) {
              Queue.offerUnsafe(progress, "exited");
            }
          });
          yield* Effect.forkChild(
            Effect.gen(function* confirmDatabase() {
              const request = yield* Deferred.await(challenge);
              const shared = yield* dependencies.confirm(request);
              targetVerified = shared;
              thread.postMessage(shared, []);
              if (shared) {
                return yield* dependencies.renewals(thread);
              }
            })
          );
          return yield* awaitQuotaExit(progress).pipe(
            Effect.tapError((failure) =>
              Effect.sync(() => {
                record(failure);
                warn(failure);
              })
            )
          );
        })
      )
    );
    if (result._tag === "Failure") {
      return result.failure;
    }
    return "exited";
  });

export const withQuota =
  (service: ManagedService, entry: URL): PoolService =>
  (owner, config) =>
    Effect.gen(function* observe() {
      const signals = yield* WriterSignals;
      const record = (code: WriterCondition) => signals?.record(code);
      if (config.expectedInventoryFile === undefined) {
        return yield* service(owner, config);
      }
      // A capture can hold a shared lease lock for up to three seconds.
      // Leave room for the heartbeat, whose deadline is one renewal.
      if (config.renewMs < 5000) {
        record("renewal_too_short");
        warn("renewal_too_short");
        return yield* service(owner, config);
      }
      const alias = config.watchAliasFile;
      if (alias === undefined || alias === "") {
        record("history_unavailable");
        warn("history_unavailable");
        return yield* service(owner, config);
      }
      if (
        config.samplerDatabaseFile === undefined ||
        config.samplerDatabaseFile === ""
      ) {
        record("database_unavailable");
        warn("database_unavailable");
        return yield* service(owner, config);
      }
      const data = quotaInput(config, owner.token, owner.confirmation);
      yield* Effect.forkChild(service(owner, config));
      let spawned = false;
      const spawn = () => {
        const worker = spawnQuota(entry, data, alias);
        spawned = true;
        return worker;
      };
      while (!owner.isStopped()) {
        if (owner.fresh()) {
          record("sampler_starting");
          const firstChild = !spawned;
          const result = yield* superviseQuota(spawn, firstChild, record, {
            confirm: seesSampler,
            renewals: (thread) => serveRenewals(thread, data, owner.fresh),
          });
          if (result === "exited" && !owner.isStopped() && owner.fresh()) {
            record("sampler_thread_stopped");
            warn("thread_stopped");
          }
        }
        // A replacement computes its first future slot afresh.
        yield* Effect.sleep(15_000);
      }
    });
