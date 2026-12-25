import "iii-effect/private";
import { readFileSync, statSync } from "node:fs";

import { PgClient } from "@effect/sql-pg";
import { Effect, Layer, Redacted, Schema } from "effect";
import { EvlogLogger, implement, layer, runMain, serve } from "iii-effect";
import { LeaseLost, lookup } from "iii-effect-adapters/generation";
import { postgresTransport } from "iii-effect-adapters/postgres-transport";
import { privateSql } from "iii-effect-adapters/private-sql";

import manifest from "../package.json" with { type: "json" };
import { status } from "./contracts.ts";
import { dailyHandler, offlineDaily } from "./daily.ts";
import { DeniedError } from "./error.ts";
import { listeners, ScimHost } from "./server.ts";
import { reportStartup, StartupRefusalError } from "./startup.ts";
import { SettingsSchema } from "./trust.ts";

const worker = layer({
  connections: manifest.connections,
  description: "Verify private client keys and count team enrollment.",
  name: manifest.name,
  version: manifest.version,
});

const configuration = () => {
  const {
    ACCESS_CONFIG_FILE: file,
    ACCESS_SCIM_HOST: scimHost = "127.0.0.1",
    POOL_NAME: pool,
    POOL_OWNER_FILE: ownerFile,
  } = process.env;
  if (file === undefined) {
    return;
  }
  if (
    pool === undefined ||
    ownerFile === undefined ||
    statSync(file).mode % 64 !== 0
  ) {
    throw new Error("Private access configuration required");
  }
  if (!Schema.is(ScimHost)(scimHost)) {
    throw new Error("Invalid provisioning address");
  }
  const settings: unknown = JSON.parse(readFileSync(file, "utf-8"));
  const owner = readFileSync(ownerFile, "utf-8").trim();
  if (!Schema.is(SettingsSchema)(settings) || !owner) {
    throw new Error("Invalid access configuration");
  }
  const url = new URL(settings.databaseUrl);
  if (
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    !url.hostname ||
    url.searchParams.has("host") ||
    url.searchParams.getAll("sslmode").length > 1 ||
    (url.hostname !== "127.0.0.1" &&
      url.searchParams.get("sslmode") !== "verify-full")
  ) {
    throw new Error("Invalid database transport");
  }
  return { settings, owner, pool, scimHost };
};

const readiness = <R>(probe: Effect.Effect<boolean, never, R>) =>
  implement(status, () =>
    Effect.gen(function* health() {
      const log = yield* EvlogLogger;
      const ready = yield* probe;
      log.set({ access: { ready } });
      return { ready };
    })
  );

const startup = Effect.gen(function* start() {
  const config = yield* Effect.try({
    try: configuration,
    catch: () => new StartupRefusalError("configuration"),
  });
  if (config === undefined) {
    return serve(readiness(Effect.succeed(false)), offlineDaily).pipe(
      Layer.provide(worker)
    );
  }
  const { settings, owner, pool, scimHost } = config;
  const driver = PgClient.layer({
    ...postgresTransport(Redacted.make(settings.databaseUrl), 11_000),
    acquireTimeout: "5 seconds",
    idleTimeout: "10 seconds",
    connectTimeout: "5 seconds",
    startupParameters: {
      statement_timeout: "5000",
      idle_in_transaction_session_timeout: "10000",
    },
  });
  const database = Layer.effectContext(
    privateSql(Layer.build(driver)).pipe(
      Effect.mapError(() => new StartupRefusalError("database"))
    )
  );
  const services = Layer.unwrap(
    Effect.gen(function* bound() {
      const token = yield* privateSql(lookup(pool, owner)).pipe(
        Effect.mapError(
          (error) =>
            new StartupRefusalError(
              error instanceof LeaseLost ? "lease" : "database"
            )
        )
      );
      const { ready } = yield* listeners(
        token,
        settings,
        Number(process.env.ACCESS_PORT ?? 39_871),
        Number(process.env.ACCESS_SCIM_PORT ?? 39_872),
        scimHost
      );
      return serve(readiness(ready), dailyHandler(token));
    })
  );
  return services.pipe(Layer.provide(database), Layer.provide(worker));
});
runMain(
  Layer.unwrap(startup).pipe(
    Layer.catchCause((cause) => {
      reportStartup(cause);
      return Layer.effectDiscard(
        Effect.fail(new DeniedError(503, "unavailable"))
      );
    })
  )
);
