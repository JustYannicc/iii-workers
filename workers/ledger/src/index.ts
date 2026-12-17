import "iii-effect/private";
import { readFileSync, statSync } from "node:fs";

import { PgClient } from "@effect/sql-pg";
import { Clock, Effect, Layer, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import { EvlogLogger, implement, layer, runMain, serve } from "iii-effect";
import { fenced, lookup } from "iii-effect-adapters/generation";
import { schedule } from "iii-effect-adapters/schedule";

import manifest from "../package.json" with { type: "json" };
import { status } from "./contracts.ts";
import { restricted } from "./ingest.ts";
import { fetchPrices, savePrices, sweep } from "./maintenance.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Record private pooled model usage and compare it with historical API prices.",
  name: manifest.name,
  version: manifest.version,
});

const enabled = process.env.LEDGER_MAINTENANCE === "enabled";
let state: "disabled" | "waiting" | "ready" | "unavailable" = enabled
  ? "waiting"
  : "disabled";

const statusLive = implement(status, () =>
  Effect.gen(function* readStatus() {
    (yield* EvlogLogger).set({ ledger: { state } });
    return { state };
  })
);

const configuration = () => {
  const pool = process.env.POOL_NAME;
  const database = process.env.POOL_DATABASE_URL_FILE;
  const owner = process.env.POOL_OWNER_FILE;
  if (
    pool === undefined ||
    database === undefined ||
    owner === undefined ||
    !pool.trim() ||
    statSync(database).mode % 64 !== 0
  ) {
    throw new Error("Private database configuration required");
  }
  const task = readFileSync(owner, "utf-8").trim();
  const address = readFileSync(database, "utf-8").trim();
  const url = new URL(address);
  if (
    !task ||
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    !url.hostname ||
    [...url.searchParams.keys()].some((key) => key !== "sslmode") ||
    url.searchParams.getAll("sslmode").length > 1 ||
    (url.hostname !== "127.0.0.1" &&
      url.searchParams.get("sslmode") !== "verify-full")
  ) {
    throw new Error("Invalid ledger transport");
  }
  return {
    pool,
    task,
    url: Redacted.make(address),
    days: Number(process.env.LEDGER_INTERVAL_DAYS ?? 181),
  };
};

const scheduled = Layer.unwrap(
  Effect.gen(function* bindTask() {
    const { pool, task, url, days } = yield* Effect.try(configuration);
    const database = PgClient.layer({
      url,
      maxConnections: 1,
      connectTimeout: "5 seconds",
      startupParameters: {
        statement_timeout: "15000",
        idle_in_transaction_session_timeout: "20000",
      },
    });
    return Layer.unwrap(
      Effect.gen(function* bindGeneration() {
        const token = yield* restricted(lookup(pool, task));
        const maintenance = Effect.gen(function* maintain() {
          const now = yield* Clock.currentTimeMillis;
          const due = yield* fenced(token, sweep(now, days));
          if (due) {
            const prices = yield* fetchPrices;
            yield* fenced(token, savePrices(prices));
          }
        }).pipe(Effect.provide(FetchHttpClient.layer), restricted);
        const run = Effect.gen(function* refresh() {
          state = (yield* Effect.isSuccess(maintenance))
            ? "ready"
            : "unavailable";
        });
        yield* run;
        const tick = schedule(
          {
            id: `${manifest.name}::maintain`,
            description:
              "Remove expired records and refresh the public price catalog when due.",
            cron: "0 */15 * * * *",
          },
          () =>
            Effect.gen(function* runTick() {
              yield* run;
              (yield* EvlogLogger).set({ ledger: { state } });
            })
        );
        return tick.layer;
      })
    ).pipe(Layer.provide(database));
  })
).pipe(
  Layer.catchCause(() =>
    Layer.effectDiscard(Effect.fail("Ledger maintenance unavailable"))
  )
);

const functions = serve(statusLive);
runMain(
  (enabled ? Layer.merge(functions, scheduled) : functions).pipe(
    Layer.provide(worker)
  )
);
