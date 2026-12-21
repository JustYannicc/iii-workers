import { createHash } from "node:crypto";

import { graceMs, releasedWeek, weekMs } from "@iii-workers/pools-tools/report";
import type { ToolWeek } from "@iii-workers/pools-tools/report";
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { recordToolWeek, retentionTime } from "ledger/ingest";

import { InvalidAttempt } from "./usage-turn.ts";

// UUIDv8 keeps these separate from random v4 turn IDs. A correction or
// replacement writer cannot give the same pool and week another ID.
export const weekId = (pool: string, week: string) => {
  const hash = createHash("sha256")
    .update(JSON.stringify(["tool_week", pool, week]))
    .digest();
  hash.writeUInt8(128 + (hash.readUInt8(6) % 16), 6);
  hash.writeUInt8(128 + (hash.readUInt8(8) % 64), 8);
  const hex = hash.toString("hex", 0, 16);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
};

const closes = (week: string) => Date.parse(week) + weekMs + graceMs;
const envelope = Schema.Struct({
  kind: Schema.Literal("tool_week"),
  week: Schema.String,
  payload: Schema.String,
});
const decode = Schema.decodeUnknownOption(envelope, {
  onExcessProperty: "error",
});

// Run only on a new release, inside the collector's fenced transaction.
// Keep the compact payload as text so jsonb cannot reorder its fields.
export const enqueueWeek = (pool: string) => (report: ToolWeek) =>
  Effect.gen(function* enqueue() {
    const sql = yield* SqlClient.SqlClient;
    const { week } = report;
    const payload = JSON.stringify(report);
    if (!releasedWeek(week, payload)) {
      return yield* new InvalidAttempt();
    }
    const turn = JSON.stringify({ kind: "tool_week", week, payload });
    const id = weekId(pool, week);
    const inserted =
      yield* sql`INSERT INTO gateway_outbox(delivery,bucket,turn,ready)
      VALUES (${id},${closes(week)},${turn}::jsonb,true)
      ON CONFLICT (delivery) DO NOTHING RETURNING delivery`;
    if (!inserted.length) {
      return false;
    }
    // A concurrent delivery may have removed the original while this
    // insert waited. Its Ledger receipt can veto, never authorize, a release.
    const prior =
      yield* sql`SELECT 1 FROM ledger_tool_weeks WHERE week=${week}`;
    if (prior.length) {
      yield* sql`DELETE FROM gateway_outbox WHERE delivery=${id}`;
      return false;
    }
    return true;
  });

interface Row {
  readonly delivery: string;
  readonly bucket: number;
  readonly turn: unknown;
}

// The existing restore projection covers every pending delivery. No
// collector state or caller evidence is needed to finish an inherited row.
export const deliverWeeks = (pool: string) =>
  Effect.gen(function* deliver() {
    const sql = yield* SqlClient.SqlClient;
    const now = yield* retentionTime;
    const batch =
      yield* sql<Row>`SELECT delivery,bucket::float8,turn FROM gateway_outbox
      WHERE ready AND turn->>'kind'='tool_week' AND bucket <= ${now}
      ORDER BY bucket,delivery LIMIT 8 FOR UPDATE`;
    let conflict = false;
    for (const row of batch) {
      const decoded = decode(row.turn);
      if (decoded._tag === "None") {
        return yield* new InvalidAttempt();
      }
      const { week, payload } = decoded.value;
      if (
        row.delivery !== weekId(pool, week) ||
        row.bucket !== closes(week) ||
        !releasedWeek(week, payload)
      ) {
        return yield* new InvalidAttempt();
      }
      // The Ledger write and removal commit together. A conflict ends
      // delivery permanently. On transient failure keep the original bytes.
      const outcome = yield* recordToolWeek({ week, payload }).pipe(
        Effect.as("stored" as const),
        Effect.catch((error) =>
          error.reason === "conflict" || error.reason === "expired"
            ? Effect.succeed(error.reason)
            : Effect.fail(error)
        )
      );
      conflict ||= outcome === "conflict";
      yield* sql`DELETE FROM gateway_outbox WHERE delivery=${row.delivery}`;
    }
    return { delivered: batch.length, conflict };
  });
