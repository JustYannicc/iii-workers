import "iii-effect/private";
import { readFileSync, statSync } from "node:fs";

import { PgClient } from "@effect/sql-pg";
import { Effect, Layer, Redacted, Schema } from "effect";
import { EvlogLogger, implement, layer, runMain, serve } from "iii-effect";
import { check, lookup } from "iii-effect-adapters/generation";

import manifest from "../package.json" with { type: "json" };
import { status } from "./contracts.ts";
import { DeniedError } from "./error.ts";
import { listeners } from "./server.ts";
import { store } from "./store.ts";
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
  return { settings, owner, pool };
};

const readiness = <R>(probe: Effect.Effect<boolean, never, R>) =>
  serve(
    implement(status, () =>
      Effect.gen(function* health() {
        const log = yield* EvlogLogger;
        const ready = yield* probe;
        log.set({ access: { ready } });
        return { ready };
      })
    )
  );

const startup = Effect.gen(function* start() {
  const config = yield* Effect.try(configuration);
  if (config === undefined) {
    return readiness(Effect.succeed(false)).pipe(Layer.provide(worker));
  }
  const { settings, owner, pool } = config;
  const database = PgClient.layer({
    url: Redacted.make(settings.databaseUrl),
    connectTimeout: "5 seconds",
    startupParameters: {
      statement_timeout: "5000",
      idle_in_transaction_session_timeout: "10000",
    },
  });
  const services = Layer.unwrap(
    Effect.gen(function* bound() {
      const token = yield* lookup(pool, owner);
      const access = store(settings.policy, check(token));
      yield* listeners(
        access,
        settings,
        Number(process.env.ACCESS_PORT ?? 39_871),
        Number(process.env.ACCESS_SCIM_PORT ?? 39_872)
      );
      return readiness(
        access.transact(() => true).pipe(Effect.orElseSucceed(() => false))
      );
    })
  );
  return services.pipe(Layer.provide(database), Layer.provide(worker));
});
runMain(
  Layer.unwrap(startup).pipe(
    Layer.catchCause(() =>
      Layer.effectDiscard(Effect.fail(new DeniedError(503, "unavailable")))
    )
  )
);
