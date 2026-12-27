import { Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";

import { aliases } from "./aliases.ts";
import { readings } from "./collector.ts";
import { closedWeek } from "./digest.ts";
import type { Target } from "./notice.ts";
import { readPolicy } from "./policy.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";
import type { RouteReading } from "./readings.ts";

interface Renewal {
  readonly incident_id: string;
  readonly provider: string;
  readonly signal_key: string;
  readonly opened_at: number;
  readonly dedupe_key: string;
}

const quiet = 6 * 60 * 60 * 1000;
const confirmedRenewals = (sql: SqlClient.SqlClient, now: number) =>
  sql<Renewal>`SELECT incident.incident_id, incident.provider, incident.signal_key,
      incident.opened_at, receipt.dedupe_key
    FROM watch_incidents incident
    JOIN (
      SELECT DISTINCT ON (incident_id) incident_id,
        regexp_replace(dedupe_key, '^notice:', '') AS renewal
      FROM watch_outbox
      WHERE dedupe_key LIKE 'notice:renewal:%' OR dedupe_key LIKE 'renewal:%'
      ORDER BY incident_id, created_at DESC, delivery_id DESC
    ) latest ON latest.incident_id = incident.incident_id
    JOIN watch_outbox receipt ON receipt.incident_id = incident.incident_id
      AND receipt.dedupe_key = 'notice:' || latest.renewal
    WHERE incident.state = 'open' AND incident.kind = 'disconnected'
      AND receipt.status = 'sent' AND receipt.created_at <= ${now - quiet}
      AND receipt.sent_at <= floor(extract(epoch FROM clock_timestamp())*1000) - ${quiet}
    ORDER BY incident.opened_at, incident.provider, incident.signal_key`;

interface Action {
  readonly provider: string;
  readonly slot: string | undefined;
  readonly opened: number;
  readonly expires: number;
  readonly reconcile: boolean;
}

export interface WeeklyActions {
  readonly zone: string;
  readonly actions: readonly Action[];
}

export interface WeeklyEvidence {
  readonly capture: number;
  readonly incidents: readonly Renewal[];
  readonly current: WeeklyActions;
}

export const unchangedEvidence = (
  sql: SqlClient.SqlClient,
  evidence: WeeklyEvidence,
  now: number
) =>
  sql`NOT EXISTS (SELECT 1 FROM watch_readings WHERE at_ms > ${evidence.capture}
      AND payload::jsonb->>'regular' = 'true')
    AND (SELECT coalesce(jsonb_agg(eligible), '[]'::jsonb)
      FROM (${confirmedRenewals(sql, now)}) eligible) = ${JSON.stringify(evidence.incidents)}::jsonb`;

const expiresAt = (
  routes: readonly RouteReading[],
  capture: number,
  renewalKey: string | undefined
) => {
  let oldest = capture;
  for (const route of routes) {
    const matches =
      renewalKey === undefined
        ? route.hold === undefined
        : route.hold?.kind === "needs_reconciliation" &&
          route.hold.occurrence !== undefined &&
          renewalKey === `notice:renewal:${route.hold.occurrence}`;
    if (
      !matches ||
      route.connected ||
      route.unavailable === true ||
      route.observedAt > capture
    ) {
      return;
    }
    oldest = Math.min(oldest, route.observedAt);
  }
  return oldest + DEFAULT_MAX_SAMPLE_GAP_MS;
};

export const weeklyActions = (config: Target, roster: readonly string[]) =>
  Effect.gen(function* currentActions() {
    const sql = yield* SqlClient.SqlClient;
    const incidents = yield* confirmedRenewals(
      sql,
      yield* Clock.currentTimeMillis
    );
    const { zone } = yield* readPolicy;
    const names = yield* aliases;
    const now = yield* Clock.currentTimeMillis;
    const from = now - DEFAULT_MAX_SAMPLE_GAP_MS;
    const recent = yield* readings(from, now);
    const sample = recent.findLast((row) => row.regular === true);
    if (!sample || sample.unavailable) {
      return {
        incidents,
        current: { zone, actions: [] },
        capture: sample?.at ?? from,
      };
    }
    const groups = Map.groupBy(sample.routes, (route) =>
      names.incident(route.provider, route.account)
    );
    const actions: Action[] = [];
    const labels = new Map<string, string>();
    const providers = new Set<string>();
    for (const incident of incidents) {
      const { provider, signal_key: key, opened_at: opened } = incident;
      const routes = groups.get(key);
      const first = routes?.[0];
      if (
        !first ||
        !config.providers.includes(provider) ||
        !Number.isSafeInteger(opened) ||
        opened < 0 ||
        opened > sample.at
      ) {
        continue;
      }
      const reconcile = first.hold !== undefined;
      const expires = expiresAt(
        routes,
        sample.at,
        reconcile ? incident.dedupe_key : undefined
      );
      if (expires === undefined) {
        continue;
      }
      if (!providers.has(provider)) {
        providers.add(provider);
        for (const label of roster) {
          labels.set(names.account(provider, label), label);
        }
      }
      const slot = labels.get(first.account);
      actions.push({ provider, slot, opened, expires, reconcile });
    }
    return { incidents, current: { zone, actions }, capture: sample.at };
  });

const limit = 8;
const age = (duration: number) => {
  const days = Math.floor(duration / 86_400_000);
  if (days === 0) {
    return "less than a day";
  }
  return days === 1 ? "1 day" : `${days} days`;
};

export const actionLines = (
  current: WeeklyActions | undefined,
  week: string,
  now: number,
  config: Target
) => {
  if (!current || closedWeek(now, current.zone)?.week !== week) {
    return [];
  }
  const rows = current.actions.filter((action) => action.expires > now);
  if (rows.length === 0) {
    return [];
  }
  const lines = ["Still needs action:"];
  const shown = rows.slice(0, limit);
  for (const row of shown) {
    const who = row.slot === undefined ? "Slot" : `Slot ${row.slot}`;
    const guidance = row.reconcile
      ? "Credential renewal was interrupted. Disconnect it with pools admin disconnect, then sign in again."
      : "Sign in again.";
    lines.push(
      `${row.provider} · ${who} disconnected · open ${age(now - row.opened)}. ${guidance}`
    );
  }
  if (rows.length > limit) {
    lines.push(`and ${rows.length - limit} more, see administrator status`);
  }
  if (shown.some((row) => row.slot === undefined)) {
    lines.push('See "accountsOut" in the operator report for which account.');
  }
  lines.push(`Sign in: ${config.signInUrl}`);
  return lines;
};
