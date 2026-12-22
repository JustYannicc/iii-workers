import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { aliases, invalidHistory } from "./aliases.ts";
import type { Aliases } from "./aliases.ts";
import { openCapture, patternOf } from "./capture-format.ts";
import { captureBytes, decodeCapture } from "./capture-layout.ts";
import type { LayoutCache } from "./capture-layout.ts";
import type { RecordedMinute } from "./contracts.ts";
import { invalidCapture } from "./failure.ts";
import { withPosition } from "./reading-order.ts";

interface Stored {
  readonly at_ms: number | string;
  readonly payload: string;
  readonly proof: string;
}

export const verifyReading = (
  names: Aliases,
  row: Stored,
  layouts?: LayoutCache
) => {
  const at = Number(row.at_ms);
  const order = names.order.open(at, row.payload, row.proof);
  const raw = decodeCapture(row.payload, { onExcessProperty: "error" });
  if ("v" in raw) {
    const minute = openCapture(raw, order, layouts);
    if (minute.at !== at) {
      throw invalidHistory();
    }
    return minute;
  }
  const sample = raw;
  if (
    !Number.isSafeInteger(at) ||
    sample.at !== at ||
    order.length !== sample.routes.length
  ) {
    throw invalidHistory();
  }
  for (const [index, route] of sample.routes.entries()) {
    const rank = order[index];
    if (rank === undefined || rank >= order.length) {
      throw invalidHistory();
    }
    withPosition(route, rank);
  }
  return sample;
};

export const PlanningLimit = Schema.Literals([
  "capture_bytes",
  "captures",
  "accounts",
  "windows",
  "providers",
  "inputs",
  "heap",
  "heap_flags",
]);
export class PlanTooLarge extends Schema.TaggedError<PlanTooLarge>()(
  "PlanTooLarge",
  { limit: Schema.optionalKey(PlanningLimit) }
) {}

const pageSize = 128;

const captures = 45 * 1440;
const minutes = 36 * 1440 + 15;
const accountBudget = 40;
const windowBudget = 108;

const excess = (accounts: number, windows: number, count: number) => {
  if (accounts > accountBudget * count) {
    return "accounts";
  }
  if (windows > windowBudget * count) {
    return "windows";
  }
  return null;
};

const observations = (sample: typeof RecordedMinute.Type) => {
  const pattern = patternOf(sample);
  return (
    pattern ?? {
      accounts: sample.routes.length,
      windows: sample.routes.reduce((n, r) => n + r.windows.length, 0),
    }
  );
};

// Extrapolate the latest inventory at the regular cadence. The actual
// reader still counts every extra capture and accepts what fits today.
export const planningWarning = (
  sample: typeof RecordedMinute.Type | undefined
) => {
  if (!sample) {
    return null;
  }
  const { accounts, windows } = observations(sample);
  return excess(accounts, windows, 1);
};

// Only inside the planner's repeatable-read snapshot. The primary key
// orders extra observations as well as scheduled minutes. Reject an
// oversized row in SQL before the driver allocates its text buffers.
export const planningReadings = (
  from: number,
  through: number,
  budget?: { rows: number; bytes: number }
) =>
  Effect.gen(function* readPages() {
    const sql = yield* SqlClient.SqlClient;
    const names = yield* aliases;
    const layouts: LayoutCache = new Map();
    const history: (typeof RecordedMinute.Type)[] = [];
    let accounts = 0;
    let windows = 0;
    // Refresh reads share one budget across all periods. Bound each driver
    // reply to 2 MiB even if every row is at the individual limit.
    const size = budget ? 16 : pageSize;
    let next = from;
    while (next <= through) {
      const fits = sql`octet_length(payload)::bigint + octet_length(proof) <= ${captureBytes}`;
      const rows = yield* sql<{
        at_ms: string;
        payload: string | null;
        proof: string | null;
      }>`
        SELECT at_ms, CASE WHEN ${fits} THEN payload END AS payload,
          CASE WHEN ${fits} THEN proof END AS proof
        FROM watch_readings WHERE at_ms >= ${next} AND at_ms <= ${through}
        ORDER BY at_ms LIMIT ${size}`;
      if (budget) {
        budget.rows -= rows.length;
      }
      if (
        (budget && budget.rows < 0) ||
        history.length + rows.length > captures
      ) {
        return yield* new PlanTooLarge({ limit: "captures" });
      }
      for (const { at_ms, payload, proof } of rows) {
        if (payload === null || proof === null) {
          return yield* new PlanTooLarge({ limit: "capture_bytes" });
        }
        if (budget) {
          budget.bytes -= Buffer.byteLength(payload) + Buffer.byteLength(proof);
          if (budget.bytes < 0) {
            return yield* new PlanTooLarge({ limit: "capture_bytes" });
          }
        }
        const sample = yield* Effect.try({
          try: () => verifyReading(names, { at_ms, payload, proof }, layouts),
          catch: invalidCapture,
        });
        const current = observations(sample);
        accounts += current.accounts;
        windows += current.windows;
        const limit = excess(accounts, windows, minutes);
        if (limit) {
          return yield* new PlanTooLarge({ limit });
        }
        history.push(sample);
        next = sample.at + 1;
      }
      if (rows.length < size) {
        break;
      }
    }
    return history;
  });
