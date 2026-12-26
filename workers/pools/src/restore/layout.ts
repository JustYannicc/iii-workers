import { bound } from "./cutoff.ts";
import type { Rule } from "./cutoff.ts";

// Every base column, including non-temporal data, has a rule. The native
// drill compares this list with the installed catalog including lazy tables.
const relation = (
  owner: string,
  groups: Partial<Record<Rule, string>>,
  ...otherOwners: string[]
) => {
  const columns: string[] = [];
  const times: string[] = [];
  for (const [rule, fields] of Object.entries(groups)) {
    if (fields === undefined) {
      throw new Error("Unknown classification");
    }
    for (const field of fields.split(" ")) {
      columns.push(field);
      const expression = bound(rule, field.slice(0, field.indexOf(":")));
      if (expression !== undefined) {
        times.push(expression);
      }
    }
  }
  return {
    owners: [owner, ...otherOwners],
    columns: columns.toSorted().join(" "),
    observed:
      times.length > 0 ? `greatest(${times.join(",")})` : "NULL::bigint",
  };
};

export const layout = new Map([
  [
    "pool_access.access_audit",
    relation("pool_access", {
      order: "sequence:int8",
      ms: "at_ms:int8",
      data: "actor:text action:text target:text",
    }),
  ],
  [
    "pool_access.access_audit_sequence_seq",
    relation("pool_access", {
      order: "last_value:int8 is_called:bool",
      data: "log_cnt:int8",
    }),
  ],
  [
    "pool_access.access_directory",
    relation("pool_access", {
      data: "singleton:bool issuer:text fingerprint:text",
      directory: "document:text",
    }),
  ],
  [
    "pool_access.access_enrollment",
    relation("pool_access", {
      data: "team:text enrolled:int4",
      ms: "at_ms:int8",
    }),
  ],
  [
    "pool_watch.watch_availability",
    relation("pool_watch", {
      ms: "at_ms:int8 checked_at:int8",
      data: "failed:bool",
      minuteClosure: "closed:bool",
      order: "generation:int8",
    }),
  ],
  [
    "pool_watch.watch_delivery_gate",
    relation("pool_watch", {
      data: "singleton:int4",
      cooldown: "blocked_until:float8",
    }),
  ],
  [
    "pool_watch.watch_evaluation_clock",
    relation("pool_watch", { data: "provider:text", ms: "at_ms:float8" }),
  ],
  [
    "pool_watch.watch_incidents",
    relation("pool_watch", {
      data: "incident_id:text provider:text kind:text signal_key:text state:text severity:text",
      external: "details:text thread_ts:text",
      ms: "opened_at:float8 updated_at:float8 last_notified_at:float8",
      order: "healthy_samples:int4 revision:int4",
    }),
  ],
  [
    "pool_watch.watch_inventory_publication",
    relation("pool_watch", {
      data: "pool:text digest:text",
      order: "revision:int8",
      ms: "issued:int8",
    }),
  ],
  [
    "pool_watch.watch_migrations",
    relation("pool_watch", { data: "version:text" }),
  ],
  [
    "pool_watch.watch_outbox",
    relation("pool_watch", {
      data: "delivery_id:text dedupe_key:text incident_id:text kind:text status:text lease_owner:text failure:text",
      notification: "payload:text",
      availability: "available_at:float8",
      marker: "lease_until:float8",
      order: "attempts:int4",
      ms: "sent_at:float8 failed_at:float8 created_at:float8",
      external: "thread_ts:text",
    }),
  ],
  [
    "pool_watch.watch_policy",
    relation("pool_watch", { data: "id:int4", policy: "policy:text" }),
  ],
  [
    "pool_watch.watch_signal_state",
    relation("pool_watch", {
      data: "provider:text kind:text signal_key:text",
      ms: "last_at:float8",
      order: "active_streak:int4",
    }),
  ],
  [
    "public.events_admin_outbox",
    relation("pool_owner", {
      data: "delivery:uuid operation:text outcome:text",
      instant: "occurred_at:timestamptz",
      order: "attempts:int4",
      retry: "retry_at:timestamptz",
    }),
  ],
  [
    "public.gateway_outbox",
    relation("pool_writer", {
      data: "delivery:uuid ready:bool",
      ms: "bucket:int8",
      turn: "turn:jsonb",
    }),
  ],
  [
    "public.gateway_policy_audit",
    relation("pool_writer", {
      data: "pool:text actor:text provider:text model:text enabled:bool",
      order: "revision:int8",
      instant: "changed_at:timestamptz",
    }),
  ],
  [
    "public.gateway_route_state",
    relation("pool_writer", { data: "pool:text", routing: "body:text" }),
  ],
  [
    "public.gateway_usage_admissions",
    relation("pool_owner", { data: "delivery:uuid", ms: "bucket:int8" }),
  ],
  [
    "public.gateway_usage_progress",
    relation("pool_owner", {
      data: "singleton:bool",
      order: "generation:int8",
      cursor: "first_bucket:int8 next_bucket:int8",
    }),
  ],
  [
    "public.gateway_usage_ranges",
    relation("pool_owner", {
      order: "generation:int8",
      ms: "first_bucket:int8",
      finalized: "finalized_at:int8",
      rangeEnd: "through_bucket:int8",
      data: "opening:bool",
    }),
  ],
  [
    "public.gateway_usage_stops",
    relation("pool_writer", {
      data: "pool:text",
      order: "generation:int8",
      cursor: "next_bucket:int8",
      ms: "closed_at:int8 settled_at:int8 resumed_at:int8",
    }),
  ],
  [
    "public.gateway_usage_takeovers",
    relation("pool_writer", {
      data: "pool:text",
      order: "generation:int8",
      ms: "quarter:int8",
    }),
  ],
  [
    "public.gateway_usage_writer",
    relation(
      "pool_owner",
      {
        data: "singleton:bool pool:text",
        order: "generation:int8",
      },
      "pool_writer"
    ),
  ],
  [
    "public.ledger_attempts",
    relation("pool_owner", {
      data: "delivery:uuid estimate:float8 stale:bool",
      ms: "bucket:int8 version:int8",
      turn: "turn:jsonb",
    }),
  ],
  [
    "public.ledger_evidence",
    relation("pool_owner", {
      data: "cutoff_id:text digest:text signature:text",
      ms: "captured:int8 fenced:int8",
      hourly: "message:text",
    }),
  ],
  [
    "public.ledger_intervals",
    relation("pool_owner", {
      closedQuarter: "bucket:int8",
      seal: "certificate:jsonb",
      data: "cells:jsonb",
    }),
  ],
  [
    "public.ledger_rates",
    relation("pool_owner", {
      ms: "retrieved:int8",
      data: "hash:text rates:jsonb",
    }),
  ],
  [
    "public.ledger_tool_weeks",
    relation("pool_owner", {
      week: "week:text",
      ledgerRelease: "payload:text",
      receipt: "recorded_at:int8",
    }),
  ],
  [
    "public.ledger_usage_losses",
    relation("pool_owner", {
      loss: "bucket:int8",
      order: "generation:int8",
      data: "opening:bool",
    }),
  ],
  [
    "public.pool_account_audit",
    relation("pool_writer", {
      data: "id:uuid pool:text account:text operation:text claim_digest:text disconnect_actor:text phase:text outcome:text",
      order: "generation:int8",
      instant:
        "started_at:timestamptz resolved_at:timestamptz reconciled_at:timestamptz",
    }),
  ],
  [
    "public.pool_admin_audit",
    relation("pool_writer", {
      data: "pool:text actor:text action:text account:text outcome:text",
      instant: "at:timestamptz",
    }),
  ],
  [
    "public.pool_leases",
    relation("pool_owner", {
      data: "pool:text owner:text lock_only:bool",
      order: "generation:int8",
      instant: "expires_at:timestamptz",
    }),
  ],
  [
    "public.pool_sampling_mode",
    relation("pool_owner", {
      data: "pool:text owner:text mode:text singleton:bool",
      order: "generation:int8",
      ms: "since_ms:int8",
    }),
  ],
  [
    "public.pool_tool_calendar",
    relation("pool_writer", { data: "pool:text", calendar: "week:text" }),
  ],
  [
    "public.pool_tool_weeks",
    relation("pool_writer", {
      data: "pool:text",
      week: "week:text",
      collectorRelease: "payload:text",
    }),
  ],
  [
    "public.watch_alias_scope",
    relation("pool_owner", { data: "id:int4 pin:text" }),
  ],
  [
    "public.watch_grant_attempts",
    relation("pool_owner", {
      data: "attempt_id:text pool:text account_id:text grant_id:text provider:text state:text redemption_outcome:text reconciliation:text quarantine_reason:text",
      order: "generation:int8",
      ms: "created_at:int8 updated_at:int8",
      drain: "drain_deadline:timestamptz",
      refills: "before_state:text expected_state:text",
    }),
  ],
  [
    "public.watch_grant_decisions",
    relation("pool_owner", {
      data: "decision_id:text decision:text reason:text account_id:text grant_id:text provider:text blocked_demand_before:float4 blocked_demand_after:float4 expected_blocked_events:int4",
      ms: "recorded_at:int8",
      marker: "redeem_at:int8",
    }),
  ],
  [
    "public.watch_grant_feed",
    relation("pool_owner", { data: "pool:text", order: "generation:int8" }),
  ],
  [
    "public.watch_readings",
    relation("pool_owner", {
      ms: "at_ms:int8",
      readings: "payload:text",
      data: "proof:text",
    }),
  ],
]);
