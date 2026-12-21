import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import type { Coverage } from "pool-restore/telemetry";

const ledger = ["ledger_attempts", "ledger_intervals", "ledger_rates"];
const restart = [
  "gateway_usage_progress",
  "gateway_usage_ranges",
  "gateway_usage_admissions",
  "ledger_usage_losses",
];
const writer = [
  "gateway_outbox",
  "gateway_usage_writer",
  "gateway_policy_audit",
  "gateway_route_state",
  "pool_account_audit",
];
const lazy = [
  "pool_admin_audit",
  "gateway_usage_takeovers",
  "pool_tool_calendar",
  "pool_tool_weeks",
];
const watch = [
  "watch_policy",
  "watch_inventory_publication",
  "watch_availability",
  "watch_incidents",
  "watch_signal_state",
  "watch_evaluation_clock",
  "watch_outbox",
  "watch_migrations",
  "watch_delivery_gate",
];
const shared = [
  "pool_leases",
  "events_admin_outbox",
  "watch_grant_attempts",
  "watch_grant_decisions",
  "watch_grant_feed",
  "watch_alias_scope",
  "watch_readings",
  "ledger_evidence",
  "ledger_tool_weeks",
  ...ledger,
  ...restart,
];

const expected = (full: boolean, coverage: Coverage) => {
  const tables = new Map<string, string>();
  const add = (role: string, schema: string, names: string[]) => {
    for (const name of names) {
      tables.set(`${schema}.${name}`, role);
    }
  };
  if (full) {
    add("pool_owner", "public", shared);
    add("pool_writer", "public", [...writer, ...lazy]);
    add("pool_access", "pool_access", [
      "access_directory",
      "access_enrollment",
      "access_audit",
    ]);
    add("pool_watch", "pool_watch", watch);
  } else {
    add("pool_writer", "public", ["gateway_outbox"]);
    add("pool_owner", "public", ledger);
    if (coverage.toolWeeks) {
      add("pool_owner", "public", ["ledger_tool_weeks"]);
    }
    if (coverage.restartFrom !== undefined) {
      add("pool_owner", "public", restart);
      add("pool_writer", "public", ["gateway_usage_writer"]);
    }
  }
  return tables;
};

// These documents also contain future limits, reset times and deadlines.
// Read only the recorded instants and keep the documents inside PostgreSQL.
const latest = (column: "body" | "payload" | "document", path: string) =>
  `(SELECT max(value::numeric) FROM jsonb_path_query(${column}::jsonb,'${path}') AS stamp(value))`;

// A malformed text record must hold without a cast error echoing its value.
const documentTime = (column: "body" | "payload" | "document", time: string) =>
  `CASE WHEN ${column} IS JSON OBJECT WITH UNIQUE KEYS AND pg_input_is_valid(${column},'jsonb')
     THEN ${time} ELSE 'NaN'::numeric END`;

const routeTime = `greatest(
  ${latest("body", "$.settled[*].settledAt")},
  ${latest("body", "$.settled[*].observedAt")},
  ${latest("body", "$.active[*].estimates[*].observedAt")})`;

const readingTime = `greatest(at_ms,
  ${latest("payload", "$.at")},
  ${latest("payload", "$.routes[*].observedAt")},
  ${latest("payload", "$.routes[*].windows[*].observedAt")})`;

// Both stores publish at or after Tuesday 00:00 UTC following the
// reported Monday (seven days plus one day of grace). The collector's
// calendar deliberately looks ahead and is not a publication.
const releaseTime = `CASE WHEN week ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    AND pg_input_is_valid(week,'date') THEN
    CASE WHEN extract(isodow FROM week::date)=1
      THEN extract(epoch FROM (week::date + 8)::timestamp)*1000
      ELSE 'NaN'::numeric END
    ELSE 'NaN'::numeric END`;

const collectorTime = documentTime(
  "payload",
  `CASE
  WHEN coalesce(payload::jsonb #>> '{report,week}',payload::jsonb->>'week') = week
    THEN ${releaseTime} ELSE 'NaN'::numeric END`
);

// Only observed times belong here. Lease expiry, retry dates, deadlines
// and scheduled redemption can legitimately fall beyond the cutoff.
const recorded = new Map([
  ["public.watch_grant_attempts", "greatest(created_at,updated_at)"],
  ["public.watch_grant_decisions", "recorded_at"],
  [
    "public.pool_account_audit",
    "extract(epoch FROM greatest(started_at,resolved_at,reconciled_at))*1000",
  ],
  ["public.gateway_policy_audit", "extract(epoch FROM changed_at)*1000"],
  ["public.pool_admin_audit", "extract(epoch FROM at)*1000"],
  ["public.gateway_usage_takeovers", "quarter"],
  ["public.pool_tool_weeks", collectorTime],
  [
    "public.ledger_tool_weeks",
    `CASE WHEN recorded_at >= (${releaseTime})
     THEN recorded_at ELSE 'NaN'::numeric END`,
  ],
  ["public.ledger_evidence", "greatest(captured,fenced)"],
  ["public.watch_readings", documentTime("payload", readingTime)],
  ["public.gateway_route_state", documentTime("body", routeTime)],
  [
    "pool_access.access_directory",
    documentTime(
      "document",
      `${latest("document", "$.counters[*].minute")} * 60000`
    ),
  ],
  [
    "public.ledger_attempts",
    "greatest(bucket,version,(turn->'bucket')::numeric)",
  ],
  ["pool_watch.watch_availability", "greatest(at_ms,checked_at)"],
  [
    "pool_watch.watch_incidents",
    "greatest(opened_at,updated_at,last_notified_at)",
  ],
  ["pool_watch.watch_signal_state", "last_at"],
  ["pool_watch.watch_evaluation_clock", "at_ms"],
  ["pool_watch.watch_inventory_publication", "issued"],
  ["pool_watch.watch_outbox", "greatest(created_at,sent_at,failed_at)"],
]);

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

export const inventory = (full: boolean, coverage: Coverage, fence: number) =>
  Effect.gen(function* compareCatalog() {
    const sql = yield* SqlClient.SqlClient;
    const relations = yield* sql<{
      name: string;
      owner: string;
      valid: boolean;
    }>`SELECT
      n.nspname || '.' || c.relname AS name, pg_get_userbyid(c.relowner) AS owner,
      c.relkind='r' AND c.relpersistence='p' AND NOT c.relrowsecurity
      AND NOT c.relhassubclass AND NOT c.relispartition
      AND has_table_privilege(c.oid,'SELECT') AS valid
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE c.relkind IN ('r','p','f','m') AND n.nspname NOT IN ('pg_catalog','information_schema')
      AND n.nspname !~ '^pg_toast'`;
    const names = expected(full, coverage);
    const present = new Set<string>();
    for (const row of relations) {
      if (names.get(row.name) !== row.owner || !row.valid) {
        return yield* Effect.fail("unexpected_table_or_permissions");
      }
      present.add(row.name);
    }
    const commitments: Record<string, string | null> = {};
    for (const name of names.keys()) {
      if (!present.has(name)) {
        if (full && lazy.some((table) => name === `public.${table}`)) {
          commitments[name] = null;
          continue;
        }
        return yield* Effect.fail("missing_table");
      }
      if (!full) {
        continue;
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
        FROM (SELECT sha256(record_send(t)) AS h, ${recorded.get(name) ?? "NULL::bigint"} AS observed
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
        return yield* Effect.fail("after_cutoff");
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
