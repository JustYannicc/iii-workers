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
const order: readonly Name[] = ["Session", "Weekly", "Opus", "Sonnet"];
const claude = new Map<string, Name>([
  ["five_hour", "Session"],
  ["seven_day", "Weekly"],
  ["seven_day_opus", "Opus"],
  ["seven_day_sonnet", "Sonnet"],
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

const valid = (name: Name, w: WindowReading, observedAt: number) =>
  w.kind === "quota" &&
  w.cadence === "fixed" &&
  w.timeZone === undefined &&
  w.unit === "basis_points" &&
  w.limit === limit &&
  w.periodMs === (name === "Session" ? session : week) &&
  w.observedAt === observedAt &&
  w.resetAt !== null &&
  w.resetAt <= observedAt + w.periodMs;

// Shared keys may repeat a balance, but must agree on all its terms.
// Resolve aliases before pooling. Never rely on model or route order.
const collect = (
  provider: Provider,
  routes: readonly RouteReading[],
  at: number,
  asOf: number
) => {
  const all = routes.filter(
    (r) => r.provider === provider && !withdrawnByAdmin(r)
  );
  if (!consistentOwnership(all)) {
    return;
  }
  const accounts = Map.groupBy(all, (r) => r.account);
  const rows = new Map<Name, WindowReading[]>();
  const buckets = new Map<string, WindowReading>();
  for (const models of accounts.values()) {
    const first = consistentAccount(models, at, asOf);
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
        !valid(name, w, first.observedAt) ||
        (prior && !sameCounter(prior, w))
      ) {
        return;
      }
      seen.add(name);
      buckets.set(w.bucket, w);
      const members = rows.get(name) ?? [];
      members.push(w);
      rows.set(name, members);
    }
  }
  return { total: accounts.size, rows };
};

// A positive remainder below one displayed basis point is still not empty.
const percentage = (balance: number, measured: number, coarse: boolean) => {
  if (coarse) {
    return Math.floor(balance / (1000 * measured)) * 10;
  }
  if (balance === 0 || balance === measured * limit) {
    return balance === 0 ? 0 : 100;
  }
  return Math.max(1, Math.min(limit - 1, Math.round(balance / measured))) / 100;
};

const pooled = (
  provider: Provider,
  name: Name,
  total: number,
  members: readonly WindowReading[],
  coarse: boolean
): LimitRow => {
  const unique = new Map(members.map((w) => [w.bucket, w]));
  const measured = unique.size;
  const resets = new Set<number>();
  let balance = 0;
  for (const w of unique.values()) {
    balance += w.remaining;
    if (w.resetAt !== null) {
      resets.add(w.resetAt);
    }
  }
  return {
    provider,
    name,
    total: total - members.length + measured,
    measured,
    percent: percentage(balance, measured, coarse),
    // The display stops early rather than carrying a balance past reset.
    nextReset: Math.floor(Math.min(...resets) / minute) * minute,
    resetTogether: resets.size === 1,
  };
};

export const limitReport = (
  reading: Reading | undefined,
  asOf: number,
  cadence: LiveReport["cadence"],
  reserve: number
): LiveReport | undefined => {
  if (
    !reading ||
    reading.regular !== true ||
    reading.unavailable === true ||
    reading.at > asOf ||
    asOf - reading.at >= DEFAULT_MAX_SAMPLE_GAP_MS
  ) {
    return;
  }
  const coarse = cadence === "quarter";
  const rows: LimitRow[] = [];
  let oldest = reading.at;
  for (const provider of ["claude", "codex"] as const) {
    // Freeze membership at the capture (or quarter close). When even
    // one observation expires, retire the live report as a whole.
    const group = collect(
      provider,
      reading.routes,
      reading.at,
      coarse ? asOf : reading.at
    );
    if (!group) {
      continue;
    }
    for (const name of order) {
      const members = group.rows.get(name);
      if (members) {
        const row = pooled(provider, name, group.total, members, coarse);
        if (row.nextReset > asOf) {
          rows.push(row);
          oldest = Math.min(oldest, ...members.map((w) => w.observedAt));
        }
      }
    }
  }
  if (!coarse && oldest + DEFAULT_MAX_SAMPLE_GAP_MS <= asOf) {
    return;
  }
  return {
    asOf: coarse ? asOf : reading.at,
    cadence,
    expiresAt: coarse ? asOf + quarter : oldest + DEFAULT_MAX_SAMPLE_GAP_MS,
    reservePercent: Math.floor(reserve * 100 + Number.EPSILON * 100),
    rows,
  };
};
