import { Context, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { calendarResetAt } from "./page-reset.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS, paidUsage } from "./readings.ts";
import type { Reading } from "./readings.ts";
import type { Projection } from "./report.ts";

const provider = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,47}$/u)
);
const link = Schema.String.check(
  Schema.isPattern(
    /^https:\/\/[A-Za-z0-9.-]+(?::[0-9]+)?(?:\/[A-Za-z0-9._/-]*)?$/u
  ),
  Schema.isMaxLength(512)
);

export const Destination = Schema.Struct({
  functionId: Schema.Literal("slack::chat::post-message"),
  channel: Schema.String.check(Schema.isPattern(/^[CG][A-Z0-9]{2,63}$/u)),
  owner: Schema.String.check(
    Schema.isPattern(/^[A-Za-z][A-Za-z0-9 -]{0,63}$/u)
  ),
  signInUrl: link,
  runbookUrl: link,
  providers: Schema.Array(provider).check(
    Schema.isUnique(),
    Schema.isMinLength(1),
    Schema.isMaxLength(24)
  ),
});
export type Target = typeof Destination.Type;

export const sealSummary = (since: number | null) =>
  since === null
    ? "Usage sealing resumed. Earlier quarters may still be missing."
    : `No usage quarters sealed since ${new Date(since).toISOString()}. Reports are incomplete for requests in that period. See “Observe and stop” in the managed supervisor guide.`;

const inventoryNotice = Schema.Struct({
  guidance: Schema.optionalKey(Schema.Literal("reconcile_first")),
  action: Schema.Literals(["opened", "updated", "recovered"]),
  kind: Schema.Literals(["heartbeat", "readings", "disconnected", "capacity"]),
  severity: Schema.Literals(["warning", "critical"]),
  provider: Schema.String,
  additional: Schema.NullOr(Schema.Int.check(Schema.isGreaterThan(0))),
  reset: Schema.NullOr(Schema.Int),
  guidanceUntil: Schema.NullOr(Schema.Int),
});
export const Notice = Schema.Union([
  inventoryNotice,
  Schema.Struct({
    kind: Schema.Literal("usage_seals"),
    provider: Schema.Literal("pool"),
    severity: Schema.Literal("warning"),
    action: Schema.Literals(["opened", "updated", "recovered"]),
    since: Schema.NullOr(Schema.Int.check(Schema.isGreaterThan(0))),
  }),
]);
export const Digest = Schema.Struct({
  week: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)),
  verdicts: Schema.Array(
    Schema.Struct({
      provider,
      disconnected: Schema.Boolean,
      coverage: Schema.Literals(["complete", "unknown"]),
    })
  ).check(Schema.isMaxLength(24)),
});
export type Publication = typeof Notice.Type | typeof Digest.Type;

interface Evidence {
  readonly now: number;
  readonly capture: number | null;
  readonly routes: Reading["routes"];
  readonly projection: Projection;
}

export const Publishing = Context.Reference<
  Evidence | { readonly sealsSince: number | null } | null
>("watch/Publishing", { defaultValue: () => null });

// A fresh capture can include older counters. Expire advice at the
// earliest point that any supporting reading would stop being current.
export const guidanceExpiry = (capture: number, routes: Reading["routes"]) => {
  let until = capture + DEFAULT_MAX_SAMPLE_GAP_MS;
  for (const route of routes) {
    until = Math.min(until, route.observedAt + DEFAULT_MAX_SAMPLE_GAP_MS);
    for (const window of route.windows) {
      until = Math.min(
        until,
        window.observedAt + DEFAULT_MAX_SAMPLE_GAP_MS,
        window.resetAt ?? until
      );
    }
  }
  return until;
};

interface Decision {
  readonly occurrence?: string | undefined;
  readonly kind: string;
  readonly action: typeof Notice.Type.action;
  readonly severity: typeof Notice.Type.severity;
  readonly provider: string;
}

const projectInventory = (input: Decision, evidence: Evidence) => {
  const { action, severity, provider: name } = input;
  // The previous release refuses a kind it does not know, tries again for days
  // and alarms about that. The sender takes the words from the incident.
  const kind = input.kind === paidUsage ? "disconnected" : input.kind;
  if (
    !(
      kind === "heartbeat" ||
      kind === "readings" ||
      kind === "disconnected" ||
      kind === "capacity"
    )
  ) {
    return;
  }
  const { capture, now, projection, routes } = evidence;
  const capacity =
    kind === "capacity" && action !== "recovered" && capture !== null;
  const evidenceRoutes = routes.filter((r) => r.provider === name);
  const plan = projection.stages[0]?.providers.find((p) => p.provider === name);
  const additional =
    capacity && projection.asOf === capture && plan?.quality === "ready"
      ? plan.additional
      : null;
  return {
    ...(kind === "disconnected" &&
      input.occurrence !== undefined && {
        guidance: "reconcile_first" as const,
      }),
    action,
    kind,
    provider: name,
    severity,
    additional:
      additional !== null && Number.isSafeInteger(additional) && additional > 0
        ? additional
        : null,
    guidanceUntil: capacity ? guidanceExpiry(capture, evidenceRoutes) : null,
    reset: capacity ? calendarResetAt(evidenceRoutes, capture, now) : null,
  } satisfies typeof Notice.Type;
};

// Only new monitor decisions can enter the delivery queue. Never interpret
// free text, including older incident details, as a notification.
export const projectNotice = (input: Decision) =>
  Effect.gen(function* project() {
    const evidence = yield* Publishing;
    const { kind, action, severity, provider: name } = input;
    if (evidence && "sealsSince" in evidence) {
      if (kind !== "usage_seals" || name !== "pool" || severity !== "warning") {
        return;
      }
      return {
        kind,
        provider: name,
        severity,
        action,
        since: evidence.sealsSince,
      } satisfies typeof Notice.Type;
    }
    return evidence ? projectInventory(input, evidence) : undefined;
  });

// A delayed opening must not be followed by a burst of overdue reminders.
export const waitingForReceipt = (id: string) =>
  Effect.gen(function* pending() {
    if (!(yield* Publishing)) {
      return false;
    }
    const sql = yield* SqlClient.SqlClient;
    const rows =
      yield* sql`SELECT 1 FROM watch_outbox WHERE incident_id=${id} AND dedupe_key LIKE 'notice:%' AND status<>'sent' LIMIT 1`;
    return rows.length > 0;
  });
