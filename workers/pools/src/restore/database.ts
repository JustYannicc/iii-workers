import { readFileSync } from "node:fs";

import { PgClient } from "@effect/sql-pg";
import { Cause, Effect, Exit, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { managedSession } from "iii-effect-adapters/managed-postgres";
import type { AccessSnapshot } from "pool-restore/access";
import type { Extraction, Policy, Usage } from "pool-restore/managed";
import type { Restart } from "pool-restore/telemetry";

import { address } from "../setup/address.ts";
import { privatePath } from "./files.ts";
import { inventory } from "./inventory.ts";
import { reader, ReaderHold } from "./reader.ts";
import { isolated, IsolationHold } from "./session.ts";

// Share the library's projections verbatim. The surrounding transaction
// belongs to this command, across all reads and both isolation checks.
const projection = (
  name: "access" | "telemetry" | "telemetry-with-tools" | "restart"
) => {
  const script = readFileSync(
    new URL(
      `../../../../packages/pool-restore/examples/${name}.sql`,
      import.meta.url
    ),
    "utf-8"
  ).trim();
  const query =
    name === "restart"
      ? script
      : script.split("SET LOCAL row_security = off;")[1]?.split("COMMIT;")[0];
  if (query === undefined || !query.trim().endsWith(";")) {
    throw new Error("Unknown restore projection");
  }
  return query
    .trim()
    .slice(0, -1)
    .replaceAll(':"access_schema"', "pool_access")
    .replaceAll(/:"(?:gateway|usage|lease|events)_schema"/gu, "public");
};

const read = <A>(name: Parameters<typeof projection>[0]) =>
  Effect.gen(function* readProjection() {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql.unsafe<{ body: A | null }>(`SELECT
      CASE WHEN octet_length(value::text)<=8388608 THEN value END AS body
      FROM (${projection(name)}) AS result(value)`);
    const body = rows[0]?.body;
    if (rows.length !== 1 || body === null || body === undefined) {
      return yield* Effect.fail("incomplete_read");
    }
    return body;
  });

type AccessRead = Omit<AccessSnapshot, "lease" | "audit" | "enrollment"> & {
  lease: AccessSnapshot["lease"] | null;
  audit: AccessSnapshot["audit"] | null;
  enrollment: AccessSnapshot["enrollment"] | null;
};

const readAccess = () =>
  Effect.gen(function* inspectAccess() {
    const { snapshot: state } = yield* read<{ snapshot: AccessRead }>("access");
    const { lease, audit, enrollment } = state;
    if (!lease) {
      return yield* Effect.fail("missing_or_live_lease");
    }
    if (!audit || !enrollment) {
      return yield* Effect.fail("missing_access_history");
    }
    return { ...state, lease, audit, enrollment };
  });

const extract = (
  database: string,
  policy: Policy,
  full: boolean,
  fence: number
) =>
  Effect.gen(function* extractSnapshot() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`;
    yield* reader(database);
    const databaseTimeMs = yield* isolated("before");
    const { coverage } = policy;
    if (databaseTimeMs < fence || databaseTimeMs - fence > policy.maxAgeMs) {
      return yield* Effect.fail("database_clock");
    }
    if (!full) {
      const [row] = yield* sql<{ present: boolean }>`SELECT EXISTS(
        SELECT FROM pg_class WHERE relname='pool_leases') AS present`;
      if (row?.present !== false) {
        return yield* Effect.fail("lease_present");
      }
    }
    const contents = yield* inventory(full, coverage, fence);
    const usage = yield* read<Usage & { readonly readOnly: boolean }>(
      coverage.toolWeeks ? "telemetry-with-tools" : "telemetry"
    );
    if (!usage.readOnly || usage.leasePresent !== full) {
      return yield* Effect.fail("incomplete_read");
    }
    const base = {
      telemetry: usage.telemetry,
      leasePresent: usage.leasePresent,
    };
    const observed: Usage =
      coverage.restartFrom === undefined
        ? base
        : { ...base, restart: yield* read<Restart>("restart") };
    const access = full ? yield* readAccess() : undefined;
    const end = yield* isolated("after");
    if (end < databaseTimeMs || end - fence > policy.maxAgeMs) {
      return yield* Effect.fail("database_clock");
    }
    const result: Extraction = {
      databaseTimeMs,
      usage: observed,
      inventory: contents,
    };
    return access ? { ...result, managed: { snapshot: access } } : result;
  });

const failures = Schema.is(
  Schema.Literals([
    "missing_or_live_lease",
    "missing_access_history",
    "after_cutoff",
    "unclassified_schema",
    "unexpected_table_or_permissions",
    "coverage_policy",
    "missing_table",
    "missing_identity",
    "lease_present",
    "incomplete_read",
    "invalid_watch_capture",
    "database_clock",
  ])
);

export const snapshot = async (
  database: string,
  policy: Policy,
  full: boolean,
  fence: number
) => {
  const layer = managedSession(PgClient, 62_000, {
    url: address(privatePath(process.env.POOL_DATABASE_URL_FILE)),
    connectTimeout: "5 seconds",
    startupParameters: {
      search_path: "pg_catalog",
      row_security: "off",
      timezone: "UTC",
      default_transaction_read_only: "on",
      lock_timeout: "2000",
      statement_timeout: "30000",
      transaction_timeout: "60000",
      idle_in_transaction_session_timeout: "10000",
    },
  });
  const result = await Effect.runPromiseExit(
    SqlClient.SqlClient.use((sql) =>
      sql.withTransaction(extract(database, policy, full, fence))
    ).pipe(Effect.provide(layer))
  );
  if (Exit.isSuccess(result)) {
    return result.value;
  }
  const reason = Option.getOrUndefined(Cause.findErrorOption(result.cause));
  if (reason instanceof IsolationHold) {
    return { hold: `database_not_isolated\n${reason.line()}` };
  }
  if (reason instanceof ReaderHold) {
    return { hold: `unsafe_reader_or_database\n${reason.line()}` };
  }
  return { hold: failures(reason) ? reason : "database_read_failed" };
};
