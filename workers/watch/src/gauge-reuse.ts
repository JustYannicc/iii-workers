// Private to Watch. A stamp binds the expensive replay to its inventory
// and policy. No route, account, roster or stamp goes to the dashboard.
import { createHash } from "node:crypto";

import { Schema } from "effect";
import { GaugeView } from "health-contract/gauges";
import type { Gauge, Gauges } from "health-contract/gauges";

import { keepApart } from "./apart-accounts.ts";
import { countsEachLimit } from "./codex-limits.ts";
import { observation } from "./gauge-projection.ts";
import { gaugeSpeed } from "./gauge-speed.ts";
import { addLocalDays, weekStart } from "./history.ts";
import type { EnrollmentTimeline } from "./history.ts";
import { minute, quarter } from "./page-quarters.ts";
import { planReadings } from "./plan-readings.ts";
import type { PolicyValues } from "./policy.ts";
import { replayPosition } from "./reading-order.ts";
import type { Reading } from "./readings.ts";
import { unreadAccounts } from "./unread-accounts.ts";
import { markWaiting } from "./waiting-accounts.ts";

const Stamp = Schema.Struct({
  at: Schema.Int,
  capture: Schema.Int,
  until: Schema.Int,
  terms: Schema.String,
  inventory: Schema.String,
});
export const GaugePlanSchema = Schema.Struct({
  view: GaugeView,
  stamp: Schema.optionalKey(Stamp),
});
export type GaugePlan = typeof GaugePlanSchema.Type;

interface Context {
  readonly policy: PolicyValues;
  readonly roster: EnrollmentTimeline & { readonly cutoff: number | null };
  readonly now: number;
}

const digest = (value: readonly unknown[]) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

// The enrollment reader clips both ends at its query bounds. Keep the
// same lower bound for a refresh and canonicalize the still-open ends.
const terms = ({ roster, policy, now }: Context) =>
  digest([
    policy,
    roster.since,
    roster.cutoff,
    roster.intervals.map((i) => [
      i.team,
      i.from,
      i.to === now + 1 ? null : i.to,
      i.enrolled,
    ]),
  ]);

// A replay that counts each limit takes only the terms of today's limits, not
// their clocks. One made anew for each session would show when it starts or
// ends.
const clockless = countsEachLimit;

const inventory = (row: Reading) => {
  // What an account can take right now doesn't enter the plan, and a few minutes
  // don't tell for how long it has waited, nor which of its models are refused.
  const waiting = new Set(
    row.routes.flatMap((r) => (r.waits === true ? [r.account] : []))
  );
  return digest([
    row.unavailable,
    row.unmeasured,
    row.routes.map((entry) => {
      const {
        observedAt: _time,
        streams: _busy,
        waits: _waits,
        windows,
        ...route
      } = entry;
      return [
        { ...route, healthy: route.healthy || waiting.has(route.account) },
        replayPosition(entry),
        windows.map(
          ({
            observedAt: _at,
            remaining: _left,
            reserved: _held,
            resetAt,
            ...window
          }) =>
            clockless(entry.provider, row) ? window : { ...window, resetAt }
        ),
      ];
    }),
  ]);
};

export const gaugePlan = (
  view: Gauges,
  context: Context,
  row: Reading | undefined
): GaugePlan => {
  if (
    row?.regular !== true ||
    !view.providers.some((r) => "sparePercent" in r)
  ) {
    return { view };
  }
  const { now: at, policy } = context;
  const week = weekStart(at, policy.zone, policy.weekStartsOn);
  const projected = new Set(
    view.providers.flatMap((r) => ("sparePercent" in r ? [r.provider] : []))
  );
  const until = Math.min(
    at + quarter,
    addLocalDays(week, 7, policy.zone),
    ...row.routes.flatMap((r) =>
      projected.has(r.provider) && !clockless(r.provider, row)
        ? r.windows.map((w) => w.resetAt ?? at)
        : []
    )
  );
  if (until <= at) {
    return { view };
  }
  return {
    view: {
      ...view,
      projectedAt: at,
      providers: view.providers.map((r) =>
        "expiresAt" in r ? { ...r, expiresAt: Math.min(r.expiresAt, until) } : r
      ),
    },
    stamp: {
      at,
      capture: row.at,
      until,
      terms: terms(context),
      inventory: inventory(row),
    },
  };
};

const sameInventory = (stamp: typeof Stamp.Type, live: readonly Reading[]) => {
  let last = stamp.capture;
  let matched = false;
  for (const row of live) {
    if (row.at < stamp.capture) {
      continue;
    }
    if (row.at - last >= 2 * minute || inventory(row) !== stamp.inventory) {
      return false;
    }
    matched ||= row.at === stamp.capture;
    last = row.at;
  }
  return matched;
};

// A bound rests on the accounts it was made without.
const stillRead = (
  latest: Reading,
  now: number,
  row: Extract<Gauge, { sparePercent: number }>
) => {
  const unread = unreadAccounts(latest, row.provider);
  if (unread.size !== (row.accounts?.unknown ?? 0)) {
    return;
  }
  const reading = observation(
    { inventoryNow: latest, now },
    row.provider,
    unread
  );
  return "state" in reading ? undefined : reading;
};

export const reuseGauges = (
  plan: GaugePlan,
  context: Context,
  recorded: readonly Reading[],
  comparisons: readonly Reading[] | null = []
): Gauges | undefined => {
  const { stamp, view } = plan;
  const { now, roster, policy } = context;
  const { counted, rows: live } = planReadings(recorded);
  // The stamp holds every account, the figures only those not kept apart.
  const latest = keepApart(live).rows.at(-1);
  if (
    !stamp ||
    latest?.regular !== true ||
    now < stamp.at ||
    now >= stamp.until ||
    latest.at < stamp.capture ||
    terms(context) !== stamp.terms ||
    !sameInventory(stamp, live)
  ) {
    return;
  }
  const speed =
    comparisons === null
      ? undefined
      : gaugeSpeed(
          keepApart([...markWaiting(counted, comparisons), ...live]).rows,
          roster,
          policy.zone
        );
  const providers: Gauge[] = [];
  for (const row of view.providers) {
    if (!("sparePercent" in row)) {
      const reading = observation({ inventoryNow: latest, now }, row.provider);
      // Never promote an unverified provider on a narrow read. In particular,
      // do not give old counts or a historical refusal a fresh timestamp.
      providers.push("state" in reading ? reading : row);
      continue;
    }
    const { speed: _previous, ...base } = row;
    const reading = stillRead(latest, now, row);
    if (!reading) {
      return;
    }
    const multiple = speed?.(row.provider);
    providers.push({
      ...base,
      ...reading,
      expiresAt: Math.min(reading.expiresAt, stamp.until),
      ...(multiple !== undefined && { speed: multiple }),
    });
  }
  return {
    ...view,
    providers,
    ...(comparisons === null && { speedUnavailable: true as const }),
  };
};
