import type { LimitRow, LiveReport } from "health-contract/live-limits";

import { limit, session, week } from "./claude-inventory.ts";
import { consistentAccount, sameCounter } from "./claude-weeks.ts";
import { minute, quarter } from "./page-quarters.ts";
import {
  consistentOwnership,
  DEFAULT_MAX_SAMPLE_GAP_MS,
  withdrawnByAdmin,
} from "./readings.ts";
import type { Reading, RouteReading, WindowReading } from "./readings.ts";

type Name = LimitRow["name"];
type Provider = LimitRow["provider"];
const order: readonly Name[] = ["Session", "Weekly", "Opus", "Sonnet", "Fable"];
const claude = new Map<string, Name>([
  ["five_hour", "Session"],
  ["seven_day", "Weekly"],
  ["seven_day_opus", "Opus"],
  ["seven_day_sonnet", "Sonnet"],
  ["seven_day_fable", "Fable"],
]);

const limitName = (provider: Provider, window: WindowReading) => {
  if (provider === "claude") {
    return claude.get(window.claudeWindow ?? "");
  }
  if (window.periodMs === session) {
    return "Session";
  }
  return window.periodMs === week ? "Weekly" : undefined;
};

const valid = (
  provider: Provider,
  name: Name,
  w: WindowReading,
  observedAt: number,
  at: number
) =>
  w.kind === "quota" &&
  w.cadence === "fixed" &&
  w.timeZone === undefined &&
  w.unit === "basis_points" &&
  w.limit === limit &&
  w.periodMs === (name === "Session" ? session : week) &&
  // Keys sharing a subscription are read apart. Each carries the oldest time.
  (w.shared ? w.observedAt <= observedAt : w.observedAt === observedAt) &&
  // Claude gives no reset time until a limit is first used.
  (w.resetAt === null
    ? provider === "claude"
    : w.resetAt <= at + w.periodMs + minute);

// A provider's clock may run up to a minute ahead of ours. Only a window
// that has just started shows it, so it must not hide the row.
const withinPeriod = (w: WindowReading) =>
  w.resetAt === null || w.periodMs === null
    ? w
    : { ...w, resetAt: Math.min(w.resetAt, w.observedAt + w.periodMs) };

// Shared keys may repeat a balance, but must agree on all its terms.
// Resolve aliases before pooling. Never rely on model or route order.
const collect = (
  provider: Provider,
  routes: readonly RouteReading[],
  at: number
) => {
  const all = routes.filter(
    (r) => r.provider === provider && !withdrawnByAdmin(r)
  );
  if (!consistentOwnership(all)) {
    return;
  }
  const accounts = Map.groupBy(all, (r) => r.account);
  const measured: { subscription: string; names: ReadonlySet<Name> }[] = [];
  const rows = new Map<Name, WindowReading[]>();
  const buckets = new Map<string, WindowReading>();
  for (const models of accounts.values()) {
    const first = consistentAccount(models, at, at);
    if (!first || first.billing !== "quota") {
      continue;
    }
    const seen = new Set<Name>();
    for (const w of first.windows) {
      const name = limitName(provider, w);
      if (!name) {
        continue;
      }
      const prior = buckets.get(w.bucket);
      if (
        seen.has(name) ||
        !valid(provider, name, w, first.observedAt, at) ||
        (prior && !sameCounter(prior, w))
      ) {
        return;
      }
      seen.add(name);
      buckets.set(w.bucket, w);
      const members = rows.get(name) ?? [];
      members.push(withinPeriod(w));
      rows.set(name, members);
    }
    // Shared keys hold the same counters, so they are one subscription.
    const subscription = first.windows
      .map((w) => w.bucket)
      .toSorted()
      .join("\n");
    measured.push({ subscription, names: seen });
  }
  return { total: accounts.size, measured, rows };
};

// Use upper edges. If one of two subscriptions is publicly known empty,
// 50% and 49% must produce the same answer. Zero belongs to the first band.
const bands = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100] as const;
const upper = (sum: number, measured: number) =>
  bands.find((edge) => sum <= edge * 100 * measured) ?? 100;

const percentage = (balance: number, measured: number) => {
  if (balance === 0 || balance === measured * limit) {
    return balance === 0 ? 0 : 100;
  }
  return Math.max(1, Math.min(limit - 1, Math.round(balance / measured))) / 100;
};

interface Pool {
  readonly provider: Provider;
  readonly name: Name;
  readonly measured: number;
  readonly total: number;
  readonly without: number;
  readonly sum: number;
  /** Earliest reset, when any measured window has one. */
  readonly first: number | undefined;
  /** Earliest time a measured window can have started. */
  readonly began: number;
  readonly together: boolean;
  readonly oldest: number;
  readonly buckets: ReadonlySet<string>;
}

// Judge a capture at its own time. A reset in the seconds before the
// boundary would otherwise remove a band and show itself.
const pools = (reading: Reading | undefined): Pool[] => {
  if (!reading || reading.regular !== true || reading.unavailable === true) {
    return [];
  }
  const result: Pool[] = [];
  for (const provider of ["claude", "codex"] as const) {
    const group = collect(provider, reading.routes, reading.at);
    if (!group) {
      continue;
    }
    for (const name of order) {
      const members = group.rows.get(name);
      if (!members) {
        continue;
      }
      const counters = new Map(members.map((w) => [w.bucket, w]));
      const values = [...counters.values()];
      const resets = new Set(values.map((w) => w.resetAt));
      const dated = [...resets].filter((time) => time !== null);
      const period = name === "Session" ? session : week;
      const lacking = group.measured.filter((a) => !a.names.has(name));
      result.push({
        provider,
        name,
        measured: counters.size,
        total: group.total - lacking.length - members.length + counters.size,
        without: new Set(lacking.map((a) => a.subscription)).size,
        sum: values.reduce((n, w) => n + w.remaining, 0),
        first: dated.length > 0 ? Math.min(...dated) : undefined,
        // Without a reset time, assume the window is as old as it can be.
        // With one, allow for a provider clock a minute ahead of ours.
        began: Math.min(
          ...values.map(
            (w) =>
              (w.resetAt === null ? w.observedAt : w.resetAt - minute) - period
          )
        ),
        together: resets.size === 1 && dated.length === 1,
        oldest: Math.min(...values.map((w) => w.observedAt)),
        buckets: new Set(counters.keys()),
      });
    }
  }
  return result;
};

// The oldest current window must have started after verified recovery.
const rolledOver = (pool: Pool, since: number) => pool.began >= since;

interface Evidence {
  readonly closing: Reading;
  readonly latest: Reading | undefined;
  readonly close: number;
  readonly now: number;
  readonly since: number | undefined;
  readonly reserve: number;
}

const counts = ({ provider, name, measured, total, without }: Pool) => ({
  provider,
  name,
  measured,
  total,
  without,
});

export const limitReport = ({
  closing,
  latest,
  close,
  now,
  since,
  reserve,
}: Evidence): LiveReport | undefined => {
  if (
    closing.regular !== true ||
    closing.unavailable === true ||
    closing.at > close ||
    closing.at <= close - minute ||
    now < close ||
    now >= close + quarter
  ) {
    return;
  }
  const current = pools(latest);
  const rows: LimitRow[] = [];
  for (const prior of pools(closing)) {
    if (since === undefined || !rolledOver(prior, since)) {
      rows.push({
        ...counts(prior),
        cadence: "quarter",
        upper: upper(prior.sum, prior.measured),
      });
      continue;
    }
    // A new subscription must first qualify at a close. A failed latest
    // capture cannot fall back to an earlier precise balance.
    const pool = current.find(
      (p) => p.provider === prior.provider && p.name === prior.name
    );
    if (
      !pool ||
      !latest ||
      !rolledOver(pool, since) ||
      [...pool.buckets].some((key) => !prior.buckets.has(key))
    ) {
      continue;
    }
    const validUntil = pool.oldest + DEFAULT_MAX_SAMPLE_GAP_MS;
    const nextReset =
      pool.first === undefined
        ? null
        : Math.floor(pool.first / minute) * minute;
    if (
      latest.at <= now &&
      now < Math.min(validUntil, nextReset ?? validUntil)
    ) {
      rows.push({
        ...counts(pool),
        cadence: "live",
        percent: percentage(pool.sum, pool.measured),
        observedAt: latest.at,
        validUntil,
        nextReset,
        resetTogether: pool.together,
      });
    }
  }
  return {
    asOf: close,
    expiresAt: close + quarter,
    reservePercent: Math.floor(reserve * 100 + Number.EPSILON * 100),
    rows,
  };
};
