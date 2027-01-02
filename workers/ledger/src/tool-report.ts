import {
  closedWeeks,
  releasedWeek,
  reportClients,
  unavailableWeek,
} from "@iii-workers/pools-tools/report";
import { Cause, Effect, Option, Semaphore } from "effect";
import type { Layer } from "effect";
import { SqlClient } from "effect/sql";
import { callerIs, EvlogLogger, implement } from "iii-effect";
import { privateSql } from "iii-effect-adapters/private-sql";

import { toolsReport, ToolsUnavailable } from "./contracts.ts";
import { leftAtStop } from "./database.ts";
import { retentionTime } from "./ingest.ts";

const read = Effect.gen(function* readToolReport() {
  const sql = yield* SqlClient.SqlClient;
  const weeks = closedWeeks(yield* retentionTime);
  const rows = yield* sql<{ week: string; payload: string }>`
    SELECT week, payload FROM ledger_tool_weeks WHERE week IN ${sql.in(weeks)}`;
  return {
    clients: reportClients,
    weeks: weeks.map((week) => {
      const row = rows.find((item) => item.week === week);
      return (row && releasedWeek(week, row.payload)) ?? unavailableWeek(week);
    }),
  };
});

// A worker name routes the read. Everything returned is already public to
// the pool. Bound connections even if an engine client polls continuously.
export const toolsReportLive = <E>(
  database: Layer.Layer<SqlClient.SqlClient, E> | null
) => {
  const reading = Semaphore.makeUnsafe(1);
  return implement(toolsReport, () =>
    Effect.gen(function* report() {
      (yield* EvlogLogger).set({ ledger: { report: "tools" } });
      if (!database || !(yield* callerIs((worker) => worker === "gateway"))) {
        return yield* new ToolsUnavailable();
      }
      const result = yield* read.pipe(
        Effect.provide(database, { local: true }),
        Effect.timeout("20 seconds"),
        privateSql,
        leftAtStop,
        reading.withPermitsIfAvailable(1)
      );
      return Option.isSome(result)
        ? result.value
        : yield* new ToolsUnavailable();
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.fail(new ToolsUnavailable())
      )
    )
  );
};
