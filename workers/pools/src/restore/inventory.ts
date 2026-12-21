import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import type { Coverage } from "pool-restore/telemetry";

import { layout } from "./layout.ts";

const restart = [
  "gateway_usage_progress",
  "gateway_usage_ranges",
  "gateway_usage_admissions",
  "ledger_usage_losses",
];
const lazy = new Set([
  "public.pool_admin_audit",
  "public.gateway_usage_takeovers",
  "public.pool_tool_calendar",
  "public.pool_tool_weeks",
]);
const sequence = "pool_access.access_audit_sequence_seq";
const expected = (full: boolean, coverage: Coverage) => {
  if (full) {
    return [...layout.keys()].filter((name) => name !== sequence);
  }
  const names = [
    "gateway_outbox",
    "ledger_attempts",
    "ledger_intervals",
    "ledger_rates",
  ];
  if (coverage.toolWeeks) {
    names.push("ledger_tool_weeks");
  }
  if (coverage.restartFrom !== undefined) {
    names.push("gateway_usage_writer", ...restart);
  }
  return names.map((name) => `public.${name}`);
};

export const catalog = Effect.gen(function* installedLayout() {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{
    name: string;
    owner: string;
    columns: string;
    valid: boolean;
  }>`SELECT
      n.nspname || '.' || c.relname AS name, pg_get_userbyid(c.relowner) AS owner,
      c.relkind='r' AND c.relpersistence='p' AND NOT c.relrowsecurity
      AND NOT c.relhassubclass AND NOT c.relispartition
      AND has_table_privilege(c.oid,'SELECT') AS valid,
      (SELECT string_agg(a.attname || ':' || t.typname,' ' ORDER BY (a.attname || ':' || t.typname) COLLATE "C")
       FROM pg_attribute a JOIN pg_type t ON t.oid=a.atttypid
       WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE c.relkind IN ('r','p','f','m','S') AND n.nspname NOT IN ('pg_catalog','information_schema')
      AND n.nspname !~ '^pg_toast'`;
});

const accessIdentity = Effect.gen(function* checkIdentity() {
  const sql = yield* SqlClient.SqlClient;
  const [identity] = yield* sql<{ ok: boolean }>`SELECT
        pg_get_serial_sequence('pool_access.access_audit','sequence')='pool_access.access_audit_sequence_seq'
        AND (SELECT relkind='S' AND relowner='pool_access'::regrole FROM pg_class
          WHERE oid=to_regclass('pool_access.access_audit_sequence_seq')) AS ok`;
  if (identity?.ok !== true) {
    return yield* Effect.fail("missing_identity");
  }
});

const presentTables = (names: readonly string[], full: boolean) =>
  Effect.gen(function* checkCatalog() {
    const present = new Set<string>();
    for (const row of yield* catalog) {
      const spec = layout.get(row.name);
      const identity = full && row.name === sequence;
      if (
        !spec ||
        spec.owner !== row.owner ||
        (!identity && (!row.valid || !names.includes(row.name)))
      ) {
        return yield* Effect.fail("unexpected_table_or_permissions");
      }
      if (spec.columns !== row.columns) {
        return yield* Effect.fail("unclassified_schema");
      }
      present.add(row.name);
    }
    return present;
  });

export const inventory = (full: boolean, coverage: Coverage, fence: number) =>
  Effect.gen(function* compareCatalog() {
    const sql = yield* SqlClient.SqlClient;
    const names = expected(full, coverage);
    const present = yield* presentTables(names, full);
    const commitments: Record<string, string | null> = {};
    for (const name of names) {
      if (!present.has(name)) {
        if (full && lazy.has(name)) {
          commitments[name] = null;
          continue;
        }
        return yield* Effect.fail("missing_table");
      }
      const spec = layout.get(name);
      if (!spec) {
        return yield* Effect.fail("unclassified_schema");
      }
      // Names come only from the fixed inventory. Binary records include
      // each field's type and length. Sorting keeps duplicates and ignores
      // the physical row order after a reload.
      const [row] = yield* sql.unsafe<{
        digest: string;
        empty: boolean;
        later: boolean;
        malformed: boolean;
      }>(
        `SELECT
        encode(sha256(int8send(count(*)) || coalesce(string_agg(h, ''::bytea ORDER BY h), ''::bytea)), 'hex') AS digest,
        count(*) = 0 AS empty, coalesce(max(observed) = 'NaN'::numeric,false) AS malformed,
        coalesce(max(observed) > $1::bigint,false) AS later
        FROM (SELECT sha256(record_send(t)) AS h, ${spec.observed} AS observed
          FROM ${name} AS t) AS rows`,
        [fence]
      );
      if (!row) {
        return yield* Effect.fail("incomplete_read");
      }
      if (row.malformed) {
        return yield* Effect.fail("incomplete_read");
      }
      if (row.later) {
        return yield* Effect.fail(
          name === "public.pool_leases"
            ? "missing_or_live_lease"
            : "after_cutoff"
        );
      }
      if (
        !row.empty &&
        ((!coverage.toolWeeks && name === "public.ledger_tool_weeks") ||
          (coverage.restartFrom === undefined &&
            restart.some((table) => name === `public.${table}`)))
      ) {
        return yield* Effect.fail("coverage_policy");
      }
      commitments[name] = row.digest;
    }
    if (full) {
      yield* accessIdentity;
    }
    return commitments;
  });
