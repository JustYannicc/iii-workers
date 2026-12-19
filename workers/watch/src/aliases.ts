import { createHmac } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
} from "node:fs";
import path from "node:path";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { WatchUnavailable } from "./failure.ts";
import { protectOrder } from "./reading-order.ts";

export const invalidHistory = () =>
  new WatchUnavailable({ message: "Private quota history unavailable" });

// One independent random input per pool, never supplied by a report caller.
// Reopen on each operation so a lost or replaced mount cannot split history.
const validLabel = Schema.is(
  Schema.NonEmptyString.check(Schema.isMaxLength(128))
);
const load = () => {
  const file = process.env.POOL_WATCH_ALIAS_FILE;
  const pool = process.env.POOL_NAME;
  if (
    file === undefined ||
    !path.isAbsolute(file) ||
    pool === undefined ||
    !/^[a-zA-Z0-9._-]{1,128}$/u.test(pool)
  ) {
    throw invalidHistory();
  }
  const fd = openSync(
    file,
    constants.O_RDONLY + constants.O_NOFOLLOW + constants.O_NONBLOCK
  );
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.geteuid?.() ||
      stat.mode % 64 !== 0 ||
      stat.size !== 32
    ) {
      throw invalidHistory();
    }
    const material = readFileSync(fd);
    if (material.length !== 32 || material.every((b) => b === material[0])) {
      throw invalidHistory();
    }
    const mac = (...parts: readonly string[]) =>
      createHmac("sha256", material)
        .update(JSON.stringify(["watch-v1", pool, ...parts]))
        .digest("hex");
    const label = (
      domain: "account" | "bucket",
      provider: string,
      value: string
    ) => {
      if (!validLabel(value) || !value.trim()) {
        throw invalidHistory();
      }
      return mac(domain, provider, value);
    };
    return {
      pin: mac("scope-v2"),
      account: (provider: string, account: string) =>
        label("account", provider, account),
      bucket: (provider: string, bucket: string) =>
        label("bucket", provider, bucket),
      incident: (provider: string, accountAlias: string) =>
        mac("disconnect", provider, accountAlias),
      order: protectOrder(Buffer.from(mac("order-v2"), "hex")),
      policy: (basis: string, payload: string) => mac("policy", basis, payload),
    };
  } finally {
    closeSync(fd);
  }
};
const material = Effect.try({ try: load, catch: invalidHistory });
export type Aliases = ReturnType<typeof load>;

export const aliases = Effect.gen(function* checkScope() {
  const names = yield* material;
  const sql = yield* SqlClient.SqlClient;
  const pins = yield* sql<{ pin: string }>`SELECT pin FROM watch_alias_scope`;
  if (pins.length !== 1 || pins[0]?.pin !== names.pin) {
    return yield* invalidHistory();
  }
  return names;
});

// Only an empty telemetry store may establish a scope. Never create a new
// pin over old rows, including after retention has expired the last sample.
export const initializeHistory = Effect.gen(function* initializeScope() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* bootstrap() {
      const existing = yield* sql.onDialectOrElse({
        pg: () =>
          sql`SELECT 1 FROM pg_catalog.pg_class WHERE relnamespace = pg_catalog.to_regnamespace(current_schema()) AND relname IN ('watch_readings','watch_alias_scope','watch_policy','watch_weekly','watch_incidents','watch_signal_state','watch_evaluation_clock','watch_outbox','watch_migrations','watch_delivery_gate') LIMIT 1`,
        orElse: () =>
          sql`SELECT 1 FROM sqlite_master WHERE name IN ('watch_readings','watch_alias_scope','watch_policy','watch_weekly','watch_incidents','watch_signal_state','watch_evaluation_clock','watch_outbox','watch_migrations','watch_delivery_gate') LIMIT 1`,
      });
      if (!existing.length) {
        const names = yield* material;
        yield* sql`CREATE TABLE watch_alias_scope (id INTEGER PRIMARY KEY CHECK (id=1), pin TEXT NOT NULL)`;
        yield* sql`INSERT INTO watch_alias_scope (id,pin) VALUES (1,${names.pin})`;
        yield* sql`CREATE TABLE watch_readings (
        at_ms BIGINT PRIMARY KEY, payload TEXT NOT NULL, proof TEXT NOT NULL
      )`;
      }
      yield* aliases;
      yield* sql`SELECT proof FROM watch_readings WHERE 1=0`;
    })
  );
}).pipe(Effect.mapError(invalidHistory));
