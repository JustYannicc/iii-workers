import { readFileSync } from "node:fs";

import { PgClient } from "@effect/sql-pg";
import { Effect, Layer } from "effect";
import type { Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import type { SqlClient } from "effect/sql";
import { EvlogLogger, implement, serve } from "iii-effect";
import type { layer } from "iii-effect";
import { fenced } from "iii-effect-adapters/generation";
import { managedSession } from "iii-effect-adapters/managed-postgres";
import { schedule } from "iii-effect-adapters/schedule";

import manifest from "../package.json" with { type: "json" };
import { status } from "./contracts.ts";
import { databaseUrl, tickDatabase } from "./database.ts";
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
import { usageReportLive } from "./usage.ts";

const poolTransport = (database: string | undefined) => {
  const pool = process.env.POOL_NAME;
  if (pool === undefined || !pool.trim()) {
    throw new Error("Private database configuration required");
  }
  return { pool, url: databaseUrl(database) };
};

const configuration = () => {
  const owner = process.env.POOL_OWNER_FILE;
  const { pool, url } = poolTransport(process.env.POOL_DATABASE_URL_FILE);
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
  budgetMs: number,
  parameters: Record<string, string> = {}
) =>
  managedSession(PgClient, budgetMs, {
    url,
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
    const { pool, url } = poolTransport(process.env.POOL_DATABASE_URL_FILE);
    const trust = trustFromEnvironment(pool, process.env);
    return trust ? { trust, database: databaseLayer(url, 20_000) } : null;
  } catch {
    return null;
  }
};

// Never fall back to the maintenance role for report calls.
const toolReader = () => {
  try {
    const { url } = poolTransport(process.env.LEDGER_TOOLS_DATABASE_URL_FILE);
    return databaseLayer(url, 20_000, { default_transaction_read_only: "on" });
  } catch {
    return null;
  }
};

export const ledger = (connect: typeof layer, enabled: boolean) => {
  const worker = connect({
    connections: manifest.connections,
    description:
      "Record private pooled model usage and compare it with historical API prices.",
    name: manifest.name,
    version: manifest.version,
  });

  let state: "disabled" | "waiting" | "ready" | "unavailable" = enabled
    ? "waiting"
    : "disabled";

  const statusLive = implement(status, () =>
    Effect.gen(function* readStatus() {
      (yield* EvlogLogger).set({ ledger: { state } });
      return { state };
    })
  );

  const scheduled = Layer.unwrap(
    Effect.gen(function* bindTask() {
      const { pool, task, url, days, pricing } =
        yield* Effect.try(configuration);
      const database = databaseLayer(url, 30_000);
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
      }).pipe(Effect.provide(FetchHttpClient.layer));
      const run = (session: Layer.Layer<SqlClient.SqlClient, unknown>) =>
        Effect.gen(function* refresh() {
          const attempt = maintenance.pipe(Effect.provide(session), restricted);
          state = (yield* Effect.isSuccess(attempt)) ? "ready" : "unavailable";
        });
      yield* run(database);
      const scheduledRun = run(tickDatabase(database));
      const tick = schedule(
        {
          id: `${manifest.name}::maintain`,
          description:
            "Remove expired records and refresh the public price catalog when due.",
          cron: "0 */15 * * * *",
        },
        () =>
          Effect.gen(function* runTick() {
            yield* scheduledRun;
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

  const functions = serve(
    statusLive,
    evidencePutLive(intakeConfiguration()),
    toolsReportLive(toolReader()),
    usageReportLive
  );
  return (enabled ? Layer.merge(functions, scheduled) : functions).pipe(
    Layer.provide(worker)
  );
};
