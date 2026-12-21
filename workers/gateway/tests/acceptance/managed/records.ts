import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";
import type { Turn } from "ledger/contracts";

import { query } from "./pg.ts";
import type { SqlRuntime } from "./pg.ts";
import { POOL } from "./pools.ts";
import { until } from "./processes.ts";

const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.JsonObject)
);

export const records = (db: SqlRuntime, providerDir: string) => {
  const transmissions = () => {
    const file = path.join(providerDir, "transmissions.jsonl");
    return existsSync(file)
      ? readFileSync(file, "utf-8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => decode(line))
      : [];
  };

  const deliveries = async () => {
    const tables = await query<{ t: string }>(
      db,
      "SELECT table_name AS t FROM information_schema.tables WHERE table_name IN ('ledger_attempts','gateway_outbox')"
    );
    const names = new Set(tables.map((t) => t.t));
    const ledger = names.has("ledger_attempts")
      ? await query<{ delivery: string; turn: Turn }>(
          db,
          "SELECT delivery::text, turn FROM ledger_attempts"
        )
      : [];
    const outbox = names.has("gateway_outbox")
      ? await query<{ delivery: string; turn: Turn; ready: boolean }>(
          db,
          "SELECT delivery::text, turn, ready FROM gateway_outbox"
        )
      : [];
    return { ledger, outbox };
  };
  const flushed = async (ms = 30_000) =>
    await until(
      "outbox flushed to Ledger",
      async () => {
        const { outbox } = await deliveries();
        return outbox.length === 0 ? true : undefined;
      },
      ms,
      500
    );
  const routeState = async () => {
    const [row] = await query<{ body: string }>(
      db,
      "SELECT body FROM gateway_route_state WHERE pool=$1",
      [POOL]
    );
    return row === undefined ? undefined : decode(row.body);
  };
  return { transmissions, deliveries, flushed, routeState };
};
