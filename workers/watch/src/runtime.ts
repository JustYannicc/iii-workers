import { readFileSync, statSync } from "node:fs";
import { connect } from "node:net";

import { PgClient } from "@effect/sql-pg";
import { Clock, Effect, Layer, Redacted, Schedule } from "effect";
import { SqlClient } from "effect/sql";
import { serve } from "iii-effect";
import { check, LeaseLost, lookup } from "iii-effect-adapters/generation";
// Monitoring is opt-in. No engine argument can choose a database, an
// operator destination, a generation owner, or the file read by the alarm.
import { privateSql } from "iii-effect-adapters/private-sql";

import { forecastLive } from "./capacity-forecast.ts";
import { claudeWeeksLive, latestClaudeReading } from "./claude-weeks-source.ts";
import { deliveryService } from "./dispatch.ts";
import { WatchUnavailable } from "./failure.ts";
import { readForecastTier } from "./forecast-size.ts";
import {
  monitorThread,
  gaugeThread,
  gaugePlanThread,
  threadRead,
} from "./forecast-thread.ts";
import type { SpawnForecast } from "./forecast-thread.ts";
import { liveGauges } from "./gauge-refresh.ts";
import { gaugesLive } from "./gauges.ts";
import { healthPath } from "./health-path.ts";
import { limitsLive } from "./live-limits-source.ts";
import { monitor, setup } from "./monitor.ts";
import { planningPressure } from "./planning-pressure.ts";
import { planningStatusLive } from "./planning-status.ts";
import { parseWatchConfig } from "./policy-config.ts";
import { readLiveLimits, readPageStatus } from "./queries.ts";
import { readSlot } from "./read-slot.ts";
import { inventorySource } from "./scheduled-inventory.ts";
import { settings } from "./settings.ts";
import type { WatchShutdown } from "./shutdown.ts";
import { statusLive } from "./status.ts";
import { availabilityPath } from "./supervisor.ts";

const privateText = (file: string | undefined) => {
  if (file === undefined || file === "" || statSync(file).mode % 64 !== 0) {
    throw new WatchUnavailable({ message: "A private file is required" });
  }
  return readFileSync(file, "utf-8").trim();
};

export const monitorOptions = (
  config: NonNullable<ReturnType<typeof parseWatchConfig>>,
  pool: string,
  file: string,
  reserved: readonly (string | undefined)[]
) => ({
  policy: config.policy,
  delivery: config.delivery,
  inventory: inventorySource(config.meteredProviders, pool, file, reserved),
});

const load = (file: string) => {
  const {
    POOL_WATCH_HEALTH: healthFile,
    POOL_NAME: pool,
    POOL_OWNER_FILE,
    POOL_DATABASE_URL_FILE,
  } = process.env;
  const owner = privateText(POOL_OWNER_FILE);
  const database = privateText(POOL_DATABASE_URL_FILE);
  const config = parseWatchConfig(privateText(file));
  if (
    healthFile === undefined ||
    healthFile === "" ||
    pool === undefined ||
    pool === "" ||
    !owner ||
    config === null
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
  return {
    options: monitorOptions(config, pool, file, [
      healthFile,
      process.env.POOL_AVAILABILITY_FILE,
      POOL_OWNER_FILE,
      POOL_DATABASE_URL_FILE,
      process.env.POOL_WATCH_ALIAS_FILE,
      process.env.POOL_USAGE_HEALTH,
      process.env.POOL_AUDIT_HEALTH,
    ]),
    healthFile: healthPath(
      healthFile,
      [
        file,
        POOL_OWNER_FILE,
        POOL_DATABASE_URL_FILE,
        process.env.POOL_WATCH_ALIAS_FILE,
      ],
      config.delivery ? process.env.POOL_WATCH_ROSTER_FILE : undefined
    ),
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

// Delivery, health and page reads share a pool. Retire only the silent
// transport. The driver still negotiates and verifies TLS on that socket.
export const monitorDatabase = (
  url: Redacted.Redacted,
  silenceMs = 30_000,
  shutdown?: WatchShutdown
) => {
  const { hostname, port } = new URL(Redacted.value(url));
  const host = hostname.startsWith("[")
    ? hostname.slice(1, -1)
    : decodeURIComponent(hostname);
  const open = () =>
    connect({
      host,
      port: port === "" ? 5432 : Number(port),
      noDelay: true,
    });
  return PgClient.layer({
    url,
    acquireTimeout: "5 seconds",
    connectTimeout: "5 seconds",
    idleTimeout: "20 seconds",
    stream: () => {
      const socket = shutdown ? shutdown.open(open) : open();
      socket.setTimeout(silenceMs, () => {
        socket.destroy();
      });
      return socket;
    },
    startupParameters: {
      // The incident check needs a fresh snapshot after the mode lock.
      default_transaction_isolation: "read committed",
      statement_timeout: "15000",
      idle_in_transaction_session_timeout: "20000",
      transaction_timeout: "30000",
    },
  });
};

export const monitoring = (
  file: string,
  spawn: SpawnForecast,
  shutdown: WatchShutdown
) =>
  Layer.unwrap(
    Effect.gen(function* bindPrivateTask() {
      const config = yield* Effect.try(() => load(file));
      const db = monitorDatabase(config.database, 30_000, shutdown);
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
            // Bound the wait for the gateway lease at startup.
            Effect.timeout("2 minutes")
          );
          const service = config.options.delivery
            ? deliveryService(
                token,
                config.options.delivery,
                config.healthFile,
                shutdown.signal
              )
            : null;
          const slot = readSlot();
          const live = yield* liveGauges(
            gaugePlanThread(config.database, spawn),
            slot,
            token
          );
          const planning = planningPressure();
          const task = {
            planning,
            observe: service?.observe,
            readPlan: monitorThread(config.database, spawn, slot),
            token,
            healthFile: config.healthFile,
            availabilityFile: config.availabilityFile,
            ...config.options,
          };
          yield* setup(task);
          const startedAt = yield* Clock.currentTimeMillis;
          return Layer.mergeAll(
            monitor({ ...task, startedAt }),
            service?.layer ?? Layer.empty,
            serve(statusLive(readPageStatus())),
            serve(
              planningStatusLive(
                check(token).pipe(
                  privateSql,
                  Effect.andThen(Clock.currentTimeMillis),
                  Effect.map(planning.status)
                )
              )
            ),
            serve(limitsLive(readLiveLimits)),
            serve(claudeWeeksLive(latestClaudeReading)),
            // Off this thread: one read holds a thread for seconds.
            serve(
              gaugesLive(
                gaugeThread(config.database, spawn),
                undefined,
                slot,
                live
              )
            ),
            serve(
              forecastLive(
                threadRead(config.database, spawn),
                undefined,
                slot,
                readForecastTier
              )
            )
          );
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
