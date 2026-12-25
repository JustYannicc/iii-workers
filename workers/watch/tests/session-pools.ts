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
  /** The first account opens a session here. */
  readonly opens?: number;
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

const layoutFor = (count: number, left: ReadonlySet<number>) => {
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
    return left.has(i)
      ? { ...base, healthy: false, unavailable: true, windows: [] }
      : {
          ...base,
          healthy: true,
          windows: names.map((claudeWindow, j) => ({
            bucket: `${account}-${claudeWindow}`,
            cadence: "fixed",
            claudeWindow,
            kind: "quota",
            limit,
            observedAt: 0,
            periodMs: j === 0 ? session : week,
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

/** One reading a minute, thirty seconds past it. */
export const readPool = (pool: Pool) => {
  const count = ((pool.weeks ?? 4) * week) / minute + (pool.extra ?? 30);
  const first = start - minute / 2;
  const accounts = Array.from({ length: pool.accounts }, (_, i) => ({
    at: 0,
    list: sessionsOf(pool, i, first + count * minute),
    spent: 0,
    weekly: 0,
  }));
  const cache: LayoutCache = new Map();
  const layouts = new Map<string, ReturnType<typeof layoutFor>>();
  const history: Reading[] = [];
  const burn: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const at = first + i * minute;
    const number = Math.floor((at - start) / week);
    const opens = number !== Math.floor((at - minute - start) / week);
    const left = new Set<number>();
    const values: number[] = [];
    for (const [a, account] of accounts.entries()) {
      if (opens) {
        account.weekly = 0;
      }
      while ((account.list[account.at]?.to ?? Infinity) <= at) {
        account.at += 1;
        account.spent = 0;
      }
      const now = account.list[account.at];
      const open =
        now !== undefined &&
        now.from <= at &&
        now.from < start + (pool.quietFrom ?? Infinity) * minute;
      if (open && i % 3 === 0) {
        account.spent += now.rate;
        account.weekly += now.rate;
        if (number >= 0) {
          burn[number] = (burn[number] ?? 0) + now.rate;
        }
      }
      values.push(0);
      if (pool.unread?.(i, a) === true) {
        left.add(a);
        continue;
      }
      const reset = start + (number + 1) * week;
      const rest = limit - account.weekly;
      values.push(
        limit - account.spent,
        0,
        open ? now.date : -1,
        rest,
        0,
        reset,
        rest,
        0,
        reset
      );
    }
    const key = [...left].join(" ");
    const { raw, order } = layouts.get(key) ?? layoutFor(pool.accounts, left);
    layouts.set(key, { order, raw });
    history.push(
      openCapture(
        {
          ...raw,
          at,
          routes: raw.routes.map(() => ({ observedAt: at })),
          values,
        },
        order,
        cache
      )
    );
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
