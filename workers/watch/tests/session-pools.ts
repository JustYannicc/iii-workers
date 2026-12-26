// Made-up Claude pools: sessions start with use, and have no date in between.
import assert from "node:assert/strict";

import { openCapture } from "../src/capture-format.ts";
import { decodeCapture, encodeCapture } from "../src/capture-layout.ts";
import type { LayoutCache } from "../src/capture-layout.ts";
import { limit, session, week } from "../src/claude-inventory.ts";
import type { Evidence } from "../src/planning.ts";
import type { Reading } from "../src/readings.ts";
import { minute, start } from "./claude-data.ts";
import type { Route } from "./claude-data.ts";

const names = ["five_hour", "seven_day", "seven_day_opus"] as const;
const hour = 60 * minute;

export interface Pool {
  readonly accounts: number;
  readonly people: number;
  readonly seed?: number;
  readonly weeks?: number;
  /** Minutes of the week after the full ones. */
  readonly extra?: number;
  /** How late the provider dates a session, from its true end. */
  readonly late?: (end: number) => number;
  /** Which accounts a minute cannot read. */
  readonly unread?: (index: number, account: number) => boolean;
  /** From when until when an account is signed out. */
  readonly out?: (account: number) => readonly [from: number, to: number][];
  /** It stays signed in for that time, but nobody uses it. */
  readonly idle?: boolean;
  /** Nobody ever uses this account. */
  readonly unused?: number;
  /** The first account opens a session here. */
  readonly opens?: number;
  /** This account's plan has no five-hour limit. */
  readonly weeklyOnly?: number;
  /** What a session counts for each point of the week. */
  readonly sessionCost?: number;
  /** Basis points each piece of work costs in a week, instead of a mix. */
  readonly rate?: (week: number, account: number) => number;
  /** Accounts without any session from this minute on. */
  readonly quietFrom?: number;
}

const random = (from: number) => {
  let state = from;
  return () => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) % 2_147_483_648;
    return Math.abs(state) / 2_147_483_648;
  };
};

interface Session {
  readonly from: number;
  readonly to: number;
  readonly date: number;
  readonly rate: number;
}

// About four sessions a day, an hour idle between them on average.
const sessionsOf = (pool: Pool, account: number, end: number) => {
  const draw = random(1 + (pool.seed ?? 1) * 1009 + account * 7919);
  const list: Session[] = [];
  let from = start + Math.floor(draw() * session);
  while (from < end) {
    const to = from + session;
    list.push({
      date: to + (pool.late?.(to) ?? 0),
      from,
      rate: 1 + Math.floor(draw() * 4),
      to,
    });
    from = to + Math.floor(draw() * 2 * hour);
  }
  const { opens } = pool;
  if (opens === undefined || account > 0) {
    return list;
  }
  const to = opens + session;
  return [
    ...list.filter((s) => s.to < opens || s.from > to),
    { date: to + (pool.late?.(to) ?? 0), from: opens, rate: 3, to },
  ].toSorted((a, b) => a.from - b.from);
};

const layoutFor = (
  count: number,
  left: ReadonlySet<number>,
  weeklyOnly: number | undefined,
  out: ReadonlySet<number>
) => {
  const routes = Array.from({ length: count }, (_, i): Route => {
    const account = `account-${i}`;
    const base = {
      account,
      billing: "quota",
      connected: true,
      maxStreams: 8,
      model: "claude-opus-5-6",
      observedAt: 0,
      provider: "claude",
      streams: 0,
    } as const;
    if (out.has(i)) {
      return { ...base, connected: false, healthy: false, windows: [] };
    }
    return left.has(i)
      ? { ...base, healthy: false, unavailable: true, windows: [] }
      : {
          ...base,
          healthy: true,
          windows: names
            .slice(i === weeklyOnly ? 1 : 0)
            .map((claudeWindow) => ({
              bucket: `${account}-${claudeWindow}`,
              cadence: "fixed",
              claudeWindow,
              kind: "quota",
              limit,
              observedAt: 0,
              periodMs: claudeWindow === "five_hour" ? session : week,
              remaining: limit,
              reserved: 0,
              resetAt: null,
              shared: false,
              unit: "basis_points",
            })),
        };
  });
  const raw = decodeCapture(encodeCapture({ at: 0, regular: true, routes }));
  assert.ok("v" in raw);
  return { order: routes.map((_, i) => i), raw };
};

const answerAge = 26_000;
// A capture keeps -1 where there is no date.
const dateOf = (end: number) => (Number.isFinite(end) ? end : -1);

/** The proxy asks at second 35, and the capture follows at the next second 1.
 * An account whose session ends in between has no reading in that capture. */
export const readPool = (pool: Pool) => {
  const count = ((pool.weeks ?? 4) * week) / minute + (pool.extra ?? 30);
  const first = start - minute + 1000;
  // The first minute whose answer can show it.
  const shownIn = (at: number) => Math.ceil((at + answerAge - first) / minute);
  const quiet = start + (pool.quietFrom ?? Infinity) * minute;
  const accounts = Array.from({ length: pool.accounts }, (_, i) => ({
    at: 0,
    index: i,
    list: i === pool.unused ? [] : sessionsOf(pool, i, first + count * minute),
    session: i !== pool.weeklyOnly,
    spent: 0,
    weekly: 0,
  }));
  const cache: LayoutCache = new Map();
  const layouts = new Map<string, ReturnType<typeof layoutFor>>();
  const history: Reading[] = [];
  const outAt = (account: number, index: number) =>
    pool.out?.(account).some(([from, to]) => from <= index && index < to) ===
    true;
  const burn: number[] = [];

  // Claude dates no limit that nobody has used, so neither does an idle twin.
  const weekEnd = (
    { index, weekly }: (typeof accounts)[number],
    number: number,
    seen: number
  ) =>
    weekly === 0 && (index === pool.unused || outAt(index, shownIn(seen)))
      ? Infinity
      : start + (number + 1) * week;

  // One account's answer, and until when it holds.
  const answer = (
    account: (typeof accounts)[number],
    seen: number,
    works: boolean
  ) => {
    const number = Math.floor((seen - start) / week);
    if (number !== Math.floor((seen - minute - start) / week)) {
      account.weekly = 0;
    }
    while ((account.list[account.at]?.to ?? Infinity) <= seen) {
      account.at += 1;
      account.spent = 0;
    }
    const now = account.list[account.at];
    const open =
      now &&
      now.from <= Math.min(seen, quiet) &&
      !outAt(account.index, shownIn(now.from))
        ? now
        : undefined;
    if (open && works && !outAt(account.index, shownIn(seen))) {
      const used = pool.rate?.(number, account.index) ?? open.rate;
      const cost = used * (pool.sessionCost ?? 1);
      account.spent = Math.min(limit, account.spent + cost);
      account.weekly += used;
      burn[number] = (burn[number] ?? 0) + used;
    }
    const reset = weekEnd(account, number, seen);
    const weekly = [limit - account.weekly, 0, dateOf(reset)];
    return {
      until: Math.min(reset, open?.date ?? Infinity),
      values: [
        ...(account.session
          ? [limit - account.spent, 0, open?.date ?? -1]
          : []),
        ...weekly,
        ...weekly,
      ],
    };
  };

  for (let i = 0; i < count; i += 1) {
    const at = first + i * minute;
    const seen = at - answerAge;
    const left = new Set<number>();
    const out = new Set<number>();
    const values: number[] = [];
    for (const [a, account] of accounts.entries()) {
      const own = answer(account, seen, i % 3 === 0);
      values.push(0);
      if (pool.idle !== true && outAt(a, i)) {
        out.add(a);
      } else if (own.until <= at || pool.unread?.(i, a) === true) {
        left.add(a);
      } else {
        values.push(...own.values);
      }
    }
    const key = `${[...left].join(" ")}/${[...out].join(" ")}`;
    const { raw, order } =
      layouts.get(key) ?? layoutFor(pool.accounts, left, pool.weeklyOnly, out);
    layouts.set(key, { order, raw });
    const routes = raw.routes.map(() => ({ observedAt: seen }));
    history.push(openCapture({ ...raw, at, routes, values }, order, cache));
  }
  return { burn, history };
};

export const evidenceFor = (
  history: readonly Reading[],
  people: number,
  provider = "claude",
  equivalentAccount = "account-0"
): Evidence => {
  const now = history.at(-1)?.at ?? start;
  return {
    counters: Array.from(
      { length: Math.floor((now - start) / (15 * minute)) },
      (_, i) => ({
        blocked: 0,
        bucket: start + i * 15 * minute,
        failures: 0,
        provider: "",
        requests: 0,
        throttles: 0,
      })
    ),
    history,
    now,
    policy: {
      annualLimit: null,
      failureRate: 0.05,
      otherMonthlyUsd: 0,
      prices: [
        {
          equivalentAccount,
          fixedMonthlyUsd: 0,
          monthlyUsdPerAccount: 25,
          priceAsOf: now,
          provider,
        },
      ],
      reserve: 0.2,
      weekStartsOn: 1,
      zone: "UTC",
    },
    roster: {
      intervals: [
        { enrolled: people, from: start - minute, team: "team", to: null },
      ],
      since: start - minute,
    },
  };
};
