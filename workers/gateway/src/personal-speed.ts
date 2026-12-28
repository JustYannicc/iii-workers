import { createHmac, randomBytes } from "node:crypto";

import * as Schema from "effect/Schema";
import { unusualSpeed, usageRate } from "health-contract/quota-speed";
import type { QuotaPoint } from "health-contract/quota-speed";

import type { Account, PersonalSpeed } from "./contracts.ts";
import { present } from "./fields.ts";
import { allowanceOf } from "./limits-allowances.ts";
import { meaningOf } from "./limits-windows.ts";
import { isSameResetTime } from "./same-reset.ts";

const minute = 60_000;
const hour = 60 * minute;
const lifetime = 10 * minute;
const Counter = Schema.Struct({
  at: Schema.Int,
  used: Schema.Int,
  reset: Schema.Int,
});
export const SpeedSample = Schema.Struct({
  index: Schema.String,
  kind: Schema.String,
  session: Schema.optionalKey(Counter),
  weekly: Schema.optionalKey(Counter),
});
type Meter = typeof SpeedSample.Type;
type Window = "session" | "weekly";
type Entry = typeof Account.Type;

export interface Sample {
  readonly at: number;
  readonly meters?: readonly Meter[];
}

const counter = (account: Entry, minutes: number) => {
  const windows = account.limits.windows.filter(
    (w) =>
      meaningOf(account.kind, w, account.plan).windowDurationMins === minutes &&
      (account.kind !== "claude" || w.name === (minutes === 300 ? "5h" : "7d"))
  );
  const [window] = windows;
  const at = Date.parse(account.limits.observedAt ?? "");
  const reset = Date.parse(window?.resetsAt ?? "");
  const used = window?.usedPercent;
  if (
    windows.length !== 1 ||
    used === undefined ||
    used < 0 ||
    used > 100 ||
    !(at < reset && reset <= at + minutes * minute)
  ) {
    return;
  }
  return { at, reset, used: Math.round(used * 100) };
};

// Keep the two common allowances independent of the balancing preference.
// A shared subscription cannot supply two independent rates.
export const makeDialMeters = () => {
  // Capacity samples live in iii state. Keep the key in this worker only.
  const secret = randomBytes(32);
  return (accounts: readonly Entry[], directory: string) => {
    const seen = new Set<string>();
    return accounts.flatMap((account): Meter | [] => {
      if (!account.enabled) {
        return [];
      }
      const { kind } = account;
      const key = allowanceOf(account);
      const index = createHmac("sha256", secret)
        .update(JSON.stringify([directory, account.index, account.plan, key]))
        .digest("hex");
      if (
        seen.has(key) ||
        !account.available ||
        account.limits.status === "error"
      ) {
        return { index, kind };
      }
      seen.add(key);
      return {
        index,
        kind,
        ...present({
          session: counter(account, 300),
          weekly: counter(account, 10_080),
        }),
      };
    });
  };
};

const valid = (
  meter: typeof Counter.Type,
  prior: typeof Counter.Type | undefined,
  at: number,
  live: boolean
) => {
  if (meter.reset <= at || meter.at > at || at - meter.at >= lifetime) {
    return false;
  }
  if (!prior) {
    return true;
  }
  const span = meter.at - prior.at;
  return (
    isSameResetTime(meter.reset, prior.reset) &&
    span >= 0 &&
    (meter.used === prior.used ||
      (meter.used > prior.used && span > 0 && span <= (live ? 2 : 15) * minute))
  );
};

const measure = (
  rows: readonly Sample[],
  current: readonly Meter[],
  window: Window,
  live: boolean
) => {
  const points: QuotaPoint[] = [];
  let before = new Map<string, typeof Counter.Type>();
  let expiresAt = Infinity;
  let reset = Infinity;
  for (const row of rows) {
    const members = row.meters?.filter((m) => m.kind === current[0]?.kind);
    if (members?.length !== current.length) {
      return;
    }
    const counters = new Map(members.map((m) => [m.index, m[window]]));
    const next = new Map<string, typeof Counter.Type>();
    let used = 0;
    let at = 0;
    expiresAt = Infinity;
    for (const member of current) {
      const meter = counters.get(member.index);
      const prior = before.get(member.index);
      if (
        !meter ||
        next.has(member.index) ||
        !valid(meter, prior, row.at, live)
      ) {
        return;
      }
      next.set(member.index, meter);
      reset = Math.min(reset, meter.reset);
      expiresAt = Math.min(expiresAt, meter.at + lifetime);
      used += meter.used;
      at += meter.at;
    }
    before = next;
    const point = { at: at / current.length, used };
    if (points.at(-1)?.at !== point.at) {
      points.push(point);
    }
  }
  const first = points.at(0);
  const last = points.at(-1);
  if (
    !first ||
    !last ||
    Math.abs(last.at - first.at - (live ? 5 * minute : hour)) >
      (live ? minute : lifetime)
  ) {
    return;
  }
  const rate = usageRate(points, live);
  return rate === undefined
    ? undefined
    : { rate, last, reset, expiresAt: Math.min(expiresAt, reset) };
};

// Use non-overlapping blocks ending before the live window. A block that
// crosses a reset or loses coverage cannot establish a usual rate.
const previousHours = (samples: readonly Sample[], through: number) => {
  const rows = samples.filter(
    (s) => s.at <= through && s.at >= through - 6 * hour
  );
  const blocks: Sample[][] = [];
  let end = rows.length - 1;
  for (const [i, row] of [...rows.entries()].toReversed()) {
    const last = rows[end];
    if (last && last.at - row.at >= hour - minute) {
      const block = rows.slice(i, end + 1);
      if (
        block.every((s, j) => s.at - (block[j - 1]?.at ?? s.at) <= 15 * minute)
      ) {
        blocks.push(block);
      }
      end = i;
    }
  }
  return blocks;
};

export const personalPace = (
  recent: readonly Sample[],
  samples: readonly Sample[],
  now: number
) => {
  const speeds: (typeof PersonalSpeed.Type)[] = [];
  const learningSpeed: string[] = [];
  const first = recent.at(0);
  const latest = recent.at(-1);
  if (
    !first ||
    !latest?.meters ||
    latest.at > now ||
    now - latest.at >= lifetime ||
    recent.some((row, i) => {
      const prior = recent[i - 1];
      return (
        prior !== undefined &&
        Math.abs(row.at - prior.at - minute) >= minute / 2
      );
    })
  ) {
    return { speeds, learningSpeed };
  }
  const history = previousHours(samples, first.at);
  for (const [kind, current] of Map.groupBy(latest.meters, (m) => m.kind)) {
    const window = current.every((m) => m.session) ? "session" : "weekly";
    if (!current.every((meter) => meter[window])) {
      continue;
    }
    const rates = history.flatMap(
      (rows) => measure(rows, current, window, false)?.rate ?? []
    );
    if (rates.length < 3 || recent.length !== 6) {
      learningSpeed.push(kind);
      continue;
    }
    const live = measure(recent, current, window, true);
    if (!live || now >= live.expiresAt) {
      continue;
    }
    const multiple = unusualSpeed(live.rate, rates);
    if (multiple === undefined) {
      continue;
    }
    const total = 10_000 * current.length;
    const left = total - live.last.used;
    const until = Math.min(live.reset, live.last.at + 5 * hour);
    const remaining = left - live.rate * ((until - live.last.at) / minute);
    speeds.push({
      kind,
      window,
      multiple,
      until,
      expiresAt: live.expiresAt,
      percent: Math.max(0, (100 * remaining) / total),
      ...(remaining <= 0 && {
        emptyAt: Math.round(live.last.at + (minute * left) / live.rate),
      }),
    });
  }
  return { speeds, learningSpeed };
};
