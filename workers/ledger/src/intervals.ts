import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import type { Range } from "./calendar.ts";
import { quarter } from "./contracts.ts";
import type { Seal } from "./contracts.ts";
import { LedgerError } from "./ingest.ts";
import type { Cell } from "./ingest.ts";

export interface Interval {
  readonly certificate: Seal;
  readonly cells: readonly Cell[];
}

export const read = ({ from, to }: Range) =>
  Effect.gen(function* readIntervals() {
    if (
      !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(to) ||
      from % quarter !== 0 ||
      to % quarter !== 0 ||
      to <= from
    ) {
      return yield* new LedgerError({ reason: "invalid" });
    }
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<Interval>`SELECT certificate,cells FROM ledger_intervals
    WHERE bucket>=${from} AND bucket<${to} ORDER BY bucket`;
  });
