import "iii-effect/private";
import { readFileSync, statSync } from "node:fs";

import { PgClient } from "@effect/sql-pg";
import { Effect, Layer, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import { EvlogLogger, implement, layer, runMain, serve } from "iii-effect";
import { fenced } from "iii-effect-adapters/generation";
import { schedule } from "iii-effect-adapters/schedule";

import manifest from "../package.json" with { type: "json" };
import { status } from "./contracts.ts";
import { evidencePutLive } from "./evidence-intake.ts";
import type { Intake } from "./evidence-intake.ts";
import { trustFromEnvironment } from "./evidence-trust.ts";
import { restricted } from "./ingest.ts";
import {
  pricesWhenDue,
  savePrices,
  startupGeneration,
  sweep,
} from "./maintenance.ts";
import { toolsReportLive } from "./tool-report.ts";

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

// The database this pool's processes share, from private files the operator
// mounts. Throws, with fixed text, when it is missing or not private.
const transport = (database: string | undefined) => {
  const pool = process.env.POOL_NAME;
  if (
    pool === undefined ||
    database === undefined ||
    !pool.trim() ||
    statSync(database).mode % 64 !== 0
  ) {
    throw new Error("Private database configuration required");
  }
  const address = readFileSync(database, "utf-8").trim();
  const url = new URL(address);
  if (
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    !url.hostname ||
    [...url.searchParams.keys()].some((key) => key !== "sslmode") ||
    url.searchParams.getAll("sslmode").length > 1 ||
    (url.hostname !== "127.0.0.1" &&
      url.searchParams.get("sslmode") !== "verify-full")
  ) {
    throw new Error("Invalid ledger transport");
  }
  return { pool, url: Redacted.make(address) };
};

const configuration = () => {
  const owner = process.env.POOL_OWNER_FILE;
  const { pool, url } = transport(process.env.POOL_DATABASE_URL_FILE);
  if (owner === undefined) {
    throw new Error("Private database configuration required");
  }
  const task = readFileSync(owner, "utf-8").trim();
  if (!task) {
    throw new Error("Invalid ledger transport");
  }
  return {
    pool,
    task,
    url,
    days: Number(process.env.LEDGER_INTERVAL_DAYS ?? 181),
    pricing: process.env.LEDGER_PRICING ?? "online",
  };
};

const databaseLayer = (
  url: Redacted.Redacted,
  parameters: Record<string, string> = {}
) =>
  PgClient.layer({
    url,
    maxConnections: 1,
    connectTimeout: "5 seconds",
    startupParameters: {
      ...parameters,
      statement_timeout: "15000",
      idle_in_transaction_session_timeout: "20000",
    },
  });

// The intake trusts only what the operator gives this process: the issuer's
// public key in a file, the pool, the coverage and the maximum age. Without
// all of them every call is refused as unavailable.
const intakeConfiguration = (): Intake | null => {
  try {
    const { pool, url } = transport(process.env.POOL_DATABASE_URL_FILE);
    const trust = trustFromEnvironment(pool, process.env);
    return trust ? { trust, database: databaseLayer(url) } : null;
  } catch {
    return null;
  }
};
const intake = intakeConfiguration();

const scheduled = Layer.unwrap(
  Effect.gen(function* bindTask() {
    const { pool, task, url, days, pricing } = yield* Effect.try(configuration);
    const database = databaseLayer(url);
    const token = yield* startupGeneration(pool, task).pipe(
      Effect.provide(database),
      restricted
    );
    const maintenance = Effect.gen(function* maintain() {
      const due = yield* fenced(token, sweep(days));
      const prices = yield* pricesWhenDue(due, pricing);
      if (prices !== null) {
        yield* fenced(token, savePrices(prices));
      }
    }).pipe(
      Effect.provide(Layer.merge(FetchHttpClient.layer, database)),
      restricted
    );
    const run = Effect.gen(function* refresh() {
      state = (yield* Effect.isSuccess(maintenance)) ? "ready" : "unavailable";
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
).pipe(
  Layer.catchCause(() =>
    Layer.effectDiscard(Effect.fail("Ledger maintenance unavailable"))
  )
);

// Never fall back to the maintenance role for report calls.
const toolReader = () => {
  try {
    const { url } = transport(process.env.LEDGER_TOOLS_DATABASE_URL_FILE);
    return databaseLayer(url, { default_transaction_read_only: "on" });
  } catch {
    return null;
  }
};

const functions = serve(
  statusLive,
  evidencePutLive(intake),
  toolsReportLive(toolReader())
);
runMain(
  (enabled ? Layer.merge(functions, scheduled) : functions).pipe(
    Layer.provide(worker)
  )
);
