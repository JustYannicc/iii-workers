import { DateTime, Option } from "effect";
import { unusualSpeed, usageRate } from "health-contract/quota-speed";
import type { QuotaPoint } from "health-contract/quota-speed";
import { resetLead } from "pool-routing/claude-windows";

import { trackFirstReset } from "./claude-first-reset.ts";
import { limit, session, week } from "./claude-inventory.ts";
import { consistentAccount, hasClaudeWeek } from "./claude-weeks.ts";
import type { EnrollmentTimeline } from "./history.ts";
import { minute } from "./page-quarters.ts";
import { enrolledAt } from "./planning.ts";
import type { Reading, WindowReading } from "./readings.ts";
import { confirmingMinutes, settleBalances } from "./settled-balances.ts";

const liveMinutes = 5;
/** How far back the live speed looks, also from a capture two minutes old. */
export const liveReach = (liveMinutes + confirmingMinutes + 3) * minute;

interface Span {
  readonly rows: readonly Reading[];
  readonly people: number;
  /** Whose bookings came back in it, so its newest minutes can hold more. */
  readonly booked: ReadonlySet<string>;
}

// Stored captures are ordered. Visit just the matching minutes, without
// expanding the other weeks of compact captures into routes.
const spanAt = (
  history: readonly Reading[],
  roster: EnrollmentTimeline,
  end: number,
  minutes: number
): Span | undefined => {
  let low = 0;
  let high = history.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const row = history[mid];
    if (row && row.at <= end + minute / 2) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  const rows: Reading[] = [];
  for (let i = low - 1; i >= 0 && rows.length <= minutes; i -= 1) {
    const row = history[i];
    if (!row || row.at < end - (minutes + 0.5) * minute) {
      break;
    }
    if (row.regular === true) {
      if (
        row.unavailable === true ||
        Math.abs(end - rows.length * minute - row.at) >= minute / 2
      ) {
        return;
      }
      rows.push(row);
    }
  }
  const first = rows.at(-1);
  const [last] = rows;
  if (
    !first ||
    !last ||
    rows.length !== minutes + 1 ||
    first.at < roster.since
  ) {
    return;
  }
  const inside = (at: number) => at > first.at && at <= last.at;
  if (
    roster.intervals.some(
      (r) => inside(r.from) || (r.to !== null && inside(r.to))
    )
  ) {
    return;
  }
  const people = enrolledAt(roster)(first.at);
  if (people < 3) {
    return;
  }
  const { lifted, rows: settled } = settleBalances(rows.toReversed());
  return { booked: new Set(lifted.keys()), people, rows: settled };
};

const common = (window: WindowReading, period: number) =>
  window.periodMs === period &&
  (window.claudeWindow === undefined ||
    window.claudeWindow === (period === session ? "five_hour" : "seven_day"));

const counters = (row: Reading, provider: string, period: number) => {
  if (
    row.unmeasured?.some((r) => r.provider === provider && r.slots > 0) === true
  ) {
    return;
  }
  const accounts = Map.groupBy(
    row.routes.filter((r) => r.provider === provider),
    (r) => r.account
  );
  const values = new Map<string, WindowReading>();
  for (const routes of accounts.values()) {
    const route = consistentAccount(routes, row.at, row.at);
    if (
      route?.billing !== "quota" ||
      !hasClaudeWeek(route) ||
      !routes.some((r) => r.healthy)
    ) {
      return;
    }
    const windows = route.windows.filter((w) => common(w, period));
    const [w] = windows;
    if (
      !w ||
      windows.length !== 1 ||
      w.shared ||
      w.kind !== "quota" ||
      w.unit !== "basis_points" ||
      w.limit !== limit ||
      w.cadence !== "fixed" ||
      (w.resetAt === null
        ? provider !== "claude"
        : w.resetAt > w.observedAt + period + resetLead(route)) ||
      values.has(w.bucket)
    ) {
      return;
    }
    values.set(w.bucket, w);
  }
  return values.size ? values : undefined;
};

type Meters = Map<string, WindowReading>;

const rate = (
  span: Span,
  provider: string,
  period: number,
  expected: Meters,
  recent: boolean
) => {
  const points: QuotaPoint[] = [];
  const continuous = trackFirstReset();
  let prior: Meters | undefined;
  for (const row of span.rows) {
    const values = counters(row, provider, period);
    if (!values || values.size !== expected.size) {
      return;
    }
    let used = 0;
    let at = 0;
    for (const [key, w] of values) {
      const before = prior?.get(key);
      if (
        !expected.has(key) ||
        !continuous(key, w) ||
        (before &&
          ((before.resetAt !== null && w.resetAt !== before.resetAt) ||
            w.remaining > before.remaining ||
            w.observedAt - before.observedAt < minute / 2 ||
            w.observedAt - before.observedAt >= 1.5 * minute))
      ) {
        return;
      }
      used += limit - w.remaining;
      at += w.observedAt;
    }
    points.push({ at: at / values.size, used });
    prior = values;
  }
  const measured = usageRate(points, recent);
  return measured === undefined ? undefined : measured / span.people;
};

export const comparisonTimes = (at: number, zone: string) => {
  const local = DateTime.makeZoned(at, { timeZone: zone });
  const times: number[] = [];
  if (Option.isSome(local)) {
    for (let weeks = 5; weeks >= 1; weeks -= 1) {
      const past = DateTime.subtract(local.value, { days: 7 * weeks });
      if (DateTime.toParts(past).hour === DateTime.toParts(local.value).hour) {
        times.push(DateTime.toEpochMillis(past));
      }
    }
  }
  return times;
};

// Where bookings of a provider come back, the five minutes before the newest
// ones are measured, and those only confirm them. Without them, nothing is
// known about the newest ones.
const liveSpans = (
  history: readonly Reading[],
  roster: EnrollmentTimeline,
  at: number
) => {
  const newest = spanAt(history, roster, at, liveMinutes);
  if (!newest) {
    return;
  }
  const whole = spanAt(history, roster, at, liveMinutes + confirmingMinutes);
  return (provider: string): Span | undefined => {
    if (whole?.booked.has(provider) === true) {
      return { ...whole, rows: whole.rows.slice(0, liveMinutes + 1) };
    }
    return newest.booked.has(provider) ? undefined : newest;
  };
};

export const gaugeSpeed = (
  history: readonly Reading[],
  roster: EnrollmentTimeline,
  zone: string
) => {
  const latest = history.at(-1);
  if (latest?.regular !== true) {
    return;
  }
  const liveFor = liveSpans(history, roster, latest.at);
  if (!liveFor) {
    return;
  }
  const prior: Span[] = [];
  for (const end of comparisonTimes(latest.at, zone)) {
    const span = spanAt(history, roster, end, 30);
    if (span) {
      prior.push(span);
    }
  }
  return (provider: string) => {
    const short = counters(latest, provider, session);
    const period = short ? session : week;
    const expected = short ?? counters(latest, provider, week);
    const live = liveFor(provider);
    if (!expected || !live || prior.length < 3) {
      return;
    }
    const current = rate(live, provider, period, expected, true);
    if (current === undefined) {
      return;
    }
    const rates = prior.flatMap(
      (span) => rate(span, provider, period, expected, false) ?? []
    );
    return unusualSpeed(current, rates);
  };
};
