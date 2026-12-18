import { readFileSync, statSync } from "node:fs";

import { PgClient } from "@effect/sql-pg";
import { Effect, Layer, Redacted, Schedule, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { LeaseLost, lookup } from "iii-effect-adapters/generation";
// Monitoring is opt-in. No engine argument can choose a database, an
// operator destination, a generation owner, or the file read by the alarm.
import { privateSql } from "iii-effect-adapters/private-sql";

import { WatchUnavailable } from "./failure.ts";
import { healthPath } from "./health-path.ts";
import { monitor, setup } from "./monitor.ts";
import { Policy } from "./policy.ts";
import { settings } from "./settings.ts";
import { availabilityPath } from "./supervisor.ts";

const RuntimeConfig = Schema.Struct({
  delivery: Schema.Null,
  policy: Schema.Struct({
    annualLimit: Policy.fields.annualLimit,
    otherMonthlyUsd: Policy.fields.otherMonthlyUsd,
    prices: Policy.fields.prices,
    weekStartsOn: Policy.fields.weekStartsOn,
    zone: Policy.fields.zone,
  }),
});

const privateText = (file: string | undefined) => {
  if (file === undefined || file === "" || statSync(file).mode % 64 !== 0) {
    throw new WatchUnavailable({ message: "A private file is required" });
  }
  return readFileSync(file, "utf-8").trim();
};

const load = (file: string) => {
  const {
    POOL_WATCH_HEALTH: healthFile,
    POOL_NAME: pool,
    POOL_OWNER_FILE,
    POOL_DATABASE_URL_FILE,
  } = process.env;
  const owner = privateText(POOL_OWNER_FILE);
  const database = privateText(POOL_DATABASE_URL_FILE);
  const config: unknown = JSON.parse(privateText(file));
  if (
    healthFile === undefined ||
    healthFile === "" ||
    pool === undefined ||
    pool === "" ||
    !owner ||
    !Schema.is(RuntimeConfig)(config)
  ) {
    throw new WatchUnavailable({ message: "Incomplete monitor configuration" });
  }
  const url = new URL(database);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !url.hostname ||
    [...url.searchParams.keys()].some((k) => k !== "sslmode") ||
    url.searchParams.getAll("sslmode").length > 1 ||
    (url.hostname !== "127.0.0.1" &&
      url.searchParams.get("sslmode") !== "verify-full")
  ) {
    throw new WatchUnavailable({
      message: "Private database transport required",
    });
  }
  new Intl.DateTimeFormat("en-US", { timeZone: config.policy.zone }).format(0);
  return {
    ...config,
    healthFile: healthPath(healthFile, [
      file,
      POOL_OWNER_FILE,
      POOL_DATABASE_URL_FILE,
      process.env.POOL_WATCH_ALIAS_FILE,
    ]),
    availabilityFile: availabilityPath(process.env.POOL_AVAILABILITY_FILE, [
      healthFile,
      process.env.POOL_WATCH_ALIAS_FILE,
      POOL_OWNER_FILE,
      POOL_DATABASE_URL_FILE,
      file,
      process.env.POOL_USAGE_HEALTH,
      process.env.POOL_AUDIT_HEALTH,
    ]),
    owner,
    pool,
    database: Redacted.make(database),
  };
};

// Compose starts before the gateway. Wait only for the bootstrap tables
// and this task's lease, never for a different owner or a failed write.
export const startupGeneration = (pool: string, owner: string) =>
  Effect.gen(function* readStartupGeneration() {
    const sql = yield* SqlClient.SqlClient;
    const [tables] = yield* sql<{ ready: boolean }>`SELECT
      to_regclass('pool_leases') IS NOT NULL AND
      to_regclass('watch_readings') IS NOT NULL AS ready`;
    if (tables?.ready !== true) {
      return yield* new LeaseLost();
    }
    return yield* lookup(pool, owner);
  });

export const monitoring = (file: string) =>
  Layer.unwrap(
    Effect.gen(function* bindPrivateTask() {
      const config = yield* Effect.try(() => load(file));
      const db = PgClient.layer({
        url: config.database,
        connectTimeout: "5 seconds",
        startupParameters: {
          statement_timeout: "15000",
          idle_in_transaction_session_timeout: "20000",
        },
      });
      return Layer.unwrap(
        Effect.gen(function* registerMonitor() {
          const token = yield* startupGeneration(
            config.pool,
            config.owner
          ).pipe(
            Effect.retry({
              schedule: Schedule.spaced("1 second"),
              while: (failure) => failure._tag === "LeaseLost",
            }),
            Effect.timeout("2 minutes")
          );
          const task = {
            token,
            healthFile: config.healthFile,
            availabilityFile: config.availabilityFile,
            delivery: config.delivery,
            policy: config.policy,
          };
          yield* setup(task);
          return monitor(task);
        }).pipe(privateSql)
      ).pipe(
        Layer.provide(settings.layer),
        Layer.provide(Layer.effectContext(Layer.build(db).pipe(privateSql)))
      );
    })
  ).pipe(
    Layer.catchCause(() =>
      Layer.effectDiscard(
        Effect.fail(
          new WatchUnavailable({ message: "Private monitoring unavailable" })
        )
      )
    )
  );
