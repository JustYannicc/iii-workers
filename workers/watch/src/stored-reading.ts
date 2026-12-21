import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { aliases, invalidHistory } from "./aliases.ts";
import type { Aliases } from "./aliases.ts";
import { RecordedMinute } from "./contracts.ts";
import { withPosition } from "./reading-order.ts";

interface Stored {
  readonly at_ms: number | string;
  readonly payload: string;
  readonly proof: string;
}

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(RecordedMinute));

export const verifyReading = (
  names: Aliases,
  row: Stored,
  labels?: Map<string, string>
) => {
  const at = Number(row.at_ms);
  const order = names.order.open(at, row.payload, row.proof);
  const sample = decode(row.payload);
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
    if (labels) {
      Object.assign(route, { account: intern(labels, route.account) });
      for (const w of route.windows) {
        Object.assign(w, { bucket: intern(labels, w.bucket) });
      }
    }
    withPosition(route, rank);
  }
  return sample;
};

// Share long aliases only within this read. A changing inventory must not
// make the dictionary itself grow with every observation.
const intern = (labels: Map<string, string>, value: string) => {
  const match = labels.get(value);
  if (match !== undefined) {
    return match;
  }
  if (labels.size < 4096) {
    labels.set(value, value);
  }
  return value;
};

export class PlanTooLarge extends Schema.TaggedError<PlanTooLarge>()(
  "PlanTooLarge",
  {}
) {}

const pageSize = 128;
const captureBytes = 128 * 1024;
const captures = 45 * 1440;
const observations = 40 * (36 * 1440 + 15);

// Only inside the planner's repeatable-read snapshot. The primary key
// orders extra observations as well as scheduled minutes. Reject an
// oversized row in SQL before the driver allocates its text buffers.
export const planningReadings = (from: number, through: number) =>
  Effect.gen(function* readPages() {
    const sql = yield* SqlClient.SqlClient;
    const names = yield* aliases;
    const labels = new Map<string, string>();
    const history: (typeof RecordedMinute.Type)[] = [];
    let routes = 0;
    let windows = 0;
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
        ORDER BY at_ms LIMIT ${pageSize}`;
      if (history.length + rows.length > captures) {
        return yield* new PlanTooLarge();
      }
      for (const { at_ms, payload, proof } of rows) {
        if (payload === null || proof === null) {
          return yield* new PlanTooLarge();
        }
        const sample = yield* Effect.try({
          try: () => verifyReading(names, { at_ms, payload, proof }, labels),
          catch: invalidHistory,
        });
        routes += sample.routes.length;
        for (const route of sample.routes) {
          windows += route.windows.length;
        }
        if (routes > observations || windows > observations) {
          return yield* new PlanTooLarge();
        }
        history.push(sample);
        next = sample.at + 1;
      }
      if (rows.length < pageSize) {
        break;
      }
    }
    return history;
  });
