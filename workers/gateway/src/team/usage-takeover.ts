import { Effect, References } from "effect";
import { SqlClient } from "effect/sql";
import { fenced, lockCreation } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";
import { bucketTime } from "ledger/contracts";
import { retentionTime } from "ledger/ingest";

import { WriterSignals } from "./writer-signals.ts";

// This is an operator record only. It cannot establish coverage or move
// the seal cursor. Never consult the inherited queue to decide when to log.
export const reportTakeover = (
  token: Generation,
  loggers: (typeof References.CurrentLoggers)["Service"],
  renewMs: number
) =>
  Effect.gen(function* recordGap() {
    const { generation, pool } = token;
    if (generation === 1) {
      return;
    }
    const quarter = bucketTime(yield* retentionTime);
    (yield* WriterSignals)?.record("usage_coverage_gap");
    yield* Effect.logWarning("usage_coverage_gap").pipe(
      Effect.provideService(References.CurrentLogAnnotations, {
        generation,
        quarter,
      }),
      Effect.provideService(References.CurrentLogSpans, []),
      Effect.provideService(References.CurrentLoggers, loggers)
    );
    const sql = yield* SqlClient.SqlClient;
    yield* fenced(
      token,
      Effect.gen(function* append() {
        const [table] = yield* sql<{ present: boolean }>`SELECT
          to_regclass('gateway_usage_takeovers') IS NOT NULL AS present`;
        if (table?.present === false) {
          yield* lockCreation("gateway_usage_takeovers");
          yield* sql`CREATE TABLE IF NOT EXISTS gateway_usage_takeovers (
          pool text NOT NULL, generation bigint NOT NULL, quarter bigint NOT NULL,
          PRIMARY KEY (pool, generation))`;
        }
        yield* sql`INSERT INTO gateway_usage_takeovers (pool, generation, quarter)
          VALUES (${pool}, ${generation}, ${quarter})`;
      })
    );
  }).pipe(privateSql, Effect.timeout(renewMs), Effect.ignore);
