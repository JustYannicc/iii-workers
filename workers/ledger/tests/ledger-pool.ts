// A made-up pool whose database a test can take away, for Ledger as it starts
// in one: its files, its environment, its tables and its lease.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { PgClient } from "@effect/sql-pg";
import { Effect, Redacted } from "effect";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { schedule } from "iii-effect-adapters/schedule";
import { onTestFinished, vi } from "vitest";

import { evidenceTable } from "../src/evidence-intake.ts";
import { initialize } from "../src/ingest.ts";
import { databaseServer } from "./database-server.ts";
import { trust } from "./evidence-fixture.ts";

/** Ledger's job, to fire as the cron worker does. */
export const job = schedule(
  { id: "ledger::maintain", description: "", cron: "0 */15 * * * *" },
  () => Effect.void
);

export const pool = async () => {
  const server = await databaseServer();
  const folder = await mkdtemp(path.join(tmpdir(), "ledger-outage-"));
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await server.close();
    await rm(folder, { recursive: true });
  });
  const url = path.join(folder, "ledger.dsn");
  const owner = path.join(folder, "owner");
  await writeFile(url, server.url, { mode: 0o600 });
  await writeFile(owner, "task", { mode: 0o600 });
  const issuer = path.join(folder, "issuer");
  await writeFile(issuer, trust.publicKey, { mode: 0o600 });
  vi.stubEnv("POOL_NAME", "pool");
  vi.stubEnv("POOL_OWNER_FILE", owner);
  vi.stubEnv("POOL_DATABASE_URL_FILE", url);
  vi.stubEnv("LEDGER_TOOLS_DATABASE_URL_FILE", url);
  vi.stubEnv("LEDGER_ISSUER_KEY_FILE", issuer);
  vi.stubEnv("LEDGER_COVERAGE_FIRST_BUCKET", String(trust.firstBucket));
  vi.stubEnv("LEDGER_EVIDENCE_MAX_AGE_MS", String(trust.maxAgeMs));
  vi.stubEnv("LEDGER_PRICING", "offline");
  await Effect.runPromise(
    createLeaseTable.pipe(
      Effect.andThen(initialize),
      Effect.andThen(evidenceTable),
      Effect.andThen(acquire("pool", "task", 600_000)),
      Effect.provide(
        PgClient.layer({ url: Redacted.make(server.url), maxConnections: 1 })
      )
    )
  );
  return server;
};
