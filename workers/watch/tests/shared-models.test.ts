// Accounts that offer several models: whether their hourly rate is known, and
// when it means that capacity is low.
import assert from "node:assert/strict";

import { test } from "vitest";

import { limit, session, week } from "../src/claude-inventory.ts";
import type { Reading, RouteReading, WindowReading } from "../src/readings.ts";
import { estimateBurn, forecast, staysShort } from "../src/runway.ts";
import { minute, start } from "./claude-data.ts";

const hour = 60 * minute;
const end = start + 26 * hour;
const [opus, sonnet, haiku, fable] = [
  "claude-opus-5-6",
  "claude-sonnet-5-6",
  "claude-haiku-5-5",
  "claude-fable-5-2",
] as const;

interface Account {
  /** What is left at the end of each limit, and what a minute takes from it. */
  readonly five?: readonly [left: number, rate: number];
  readonly week: readonly [left: number, rate: number];
  readonly fable?: number;
  readonly models?: readonly string[];
  readonly at?: (
    route: RouteReading,
    minutesAgo: number
  ) => Partial<RouteReading>;
}

const pool = (accounts: readonly Account[]): readonly Reading[] =>
  Array.from({ length: 62 }, (_, i) => {
    const ago = 61 - i;
    const at = end - ago * minute;
    const observedAt = at - 30_000;
    return {
      at,
      regular: true,
      routes: accounts.flatMap((account, index) => {
        const { five = [9000, 0], models = [opus, sonnet, haiku] } = account;
        const read = (
          claudeWindow: NonNullable<WindowReading["claudeWindow"]>,
          [left, rate]: readonly [number, number]
        ): WindowReading => ({
          bucket: `${index}-${claudeWindow}`,
          cadence: "fixed",
          claudeWindow,
          kind: "quota",
          limit,
          observedAt,
          periodMs: claudeWindow === "five_hour" ? session : week,
          remaining: Math.min(limit, left + ago * rate),
          reserved: 0,
          resetAt: end + (claudeWindow === "five_hour" ? 3 : 48) * hour,
          shared: false,
          unit: "basis_points",
        });
        const windows = [
          read("five_hour", five),
          read("seven_day", account.week),
          ...(account.fable === undefined
            ? []
            : [read("seven_day_fable", [account.fable, 0])]),
        ];
        return models.map((model): RouteReading => {
          const route: RouteReading = {
            account: `account-${index}`,
            billing: "quota",
            connected: true,
            healthy: true,
            maxStreams: 8,
            model,
            observedAt,
            provider: "claude",
            streams: 0,
            windows,
          };
          return { ...route, ...account.at?.(route, ago) };
        });
      }),
    };
  });
const stateOf = (accounts: readonly Account[]) =>
  forecast("claude", pool(accounts), end + 14_000).state;

const draining: Account = { week: [1800, 10] };

test("models of one subscription count as one workload", () => {
  const three = estimateBurn("claude", pool([draining, draining]), end);
  assert.equal(three.learning, false);
  assert.equal(three.byModel[opus]?.basis_points?.perMinute, 20);
  assert.deepEqual(three.byModel[opus], three.byModel[haiku]);
  const alone = { ...draining, models: [opus] };
  assert.equal(stateOf([alone, alone]), "low");
  assert.equal(stateOf([draining, draining]), "low");
});

test("the five-hour limit’s percentages say nothing about the week", () => {
  // Five hours would last 90 minutes more, then they are whole again. At their
  // pace the week would be gone in an hour, at its own it lasts for days.
  const busy: Account = { five: [9000, 16], week: [1000, 2] };
  assert.equal(stateOf([busy]), "healthy");
  assert.equal(stateOf([{ ...busy, week: [400, 2] }]), "low");
});

test("a week of one model family holds back only that family", () => {
  const models = [fable, opus, sonnet, haiku];
  const spent: Account = { fable: 0, models, week: [8000, 1] };
  assert.equal(stateOf([spent, spent]), "healthy");
  // Without another model, it is all there is.
  const alone = { ...spent, models: [fable] };
  assert.equal(stateOf([alone, alone]), "exhausted");
});

test("the others are measured without an account that is signed out", () => {
  const signedOut: Account = {
    at: () => ({ connected: false, healthy: false, windows: [] }),
    week: [9000, 0],
  };
  assert.equal(stateOf([draining, draining, signedOut]), "low");
  const paid: Account = {
    at: () => ({
      connected: false,
      healthy: false,
      hold: { kind: "paid_usage" },
      windows: [],
    }),
    week: [9000, 0],
  };
  assert.equal(stateOf([draining, draining, paid]), "low");
  const calm: Account = { week: [8000, 1] };
  assert.equal(stateOf([calm, signedOut]), "healthy");
});

test("full streams do not empty an account", () => {
  const low: Account = { five: [300, 2], week: [5000, 0] };
  const busy: Account = {
    at: (_, ago) => ({ streams: ago < 2 ? 8 : 0 }),
    week: [9000, 1],
  };
  assert.equal(stateOf([low, busy, busy]), "healthy");
});

test("work goes to every account, whichever of the models it offers", () => {
  const even: Omit<Account, "models"> = { week: [6000, 6] };
  const mixed = [[opus], [sonnet], [opus, sonnet], [opus, sonnet]];
  assert.equal(
    stateOf(mixed.map((models) => ({ ...even, models }))),
    "healthy"
  );
});

const unread = { healthy: false, unavailable: true, windows: [] } as const;

test("a few unread minutes do not cost the rate", () => {
  for (const [minutes, state] of [
    [1, "low"],
    [8, "low"],
    // Nobody knows what happened in a longer gap.
    [12, "learning"],
  ] as const) {
    const renewed: Account = {
      ...draining,
      at: (_, ago) => (ago > 20 && ago <= 20 + minutes ? unread : {}),
    };
    assert.equal(stateOf([draining, renewed]), state, `${minutes}`);
  }
});

// The five hours of the account, by how long ago the reading was.
const fiveHours = (
  terms: (ago: number) => Pick<WindowReading, "remaining" | "resetAt">
): Account => ({
  ...draining,
  at: ({ windows }, ago) => ({
    windows: windows.map((w) =>
      w.claudeWindow === "five_hour" ? { ...w, ...terms(ago) } : w
    ),
  }),
});

test("a session that starts late, without a date at first, keeps the rate", () => {
  const next = end - 20 * minute + session;
  const account = fiveHours((ago) => {
    if (ago > 40) {
      return { remaining: 5000, resetAt: end - 40 * minute };
    }
    return ago > 20
      ? { remaining: limit, resetAt: null }
      : { remaining: limit - 100, resetAt: next };
  });
  assert.equal(stateOf([account, draining]), "low");
});

test("a first date that comes minutes late covers the use before it", () => {
  const account = fiveHours((ago) => ({
    remaining: ago > 30 ? limit : limit - (31 - ago) * 10,
    resetAt: ago > 26 ? null : end - 31 * minute + session,
  }));
  assert.equal(stateOf([account, draining]), "low");
});

const goesOn = (accounts: readonly Account[]) =>
  staysShort("claude", pool(accounts), end + 14_000);
const quiet = (left: number): Account => ({ week: [left, 0] });

test("an entry stays open while no account that serves has a tenth left", () => {
  const cooling: Account = {
    ...quiet(5000),
    at: (_, ago) => ({ healthy: ago > 0 }),
  };
  assert.equal(stateOf([quiet(900), quiet(500)]), "healthy");
  assert.equal(goesOn([quiet(900), quiet(500)]), true);
  assert.equal(goesOn([quiet(1000), quiet(0)]), false);
  assert.equal(goesOn([quiet(500), cooling]), true);
  // It would last four hours, but not six.
  const slow: Account = { week: [3000, 10] };
  assert.equal(stateOf([slow]), "healthy");
  assert.equal(goesOn([slow]), true);
});

test("an account that just came counts with what it has", () => {
  const absent = { connected: false, healthy: false, windows: [] } as const;
  const signedIn: Account = {
    at: (_, ago) => (ago > 10 ? absent : {}),
    week: [9000, 0],
  };
  assert.equal(stateOf([draining, signedIn]), "healthy");
  assert.equal(goesOn([draining, signedIn]), false);
  const little: Account = { ...signedIn, week: [300, 0] };
  assert.equal(stateOf([draining, little]), "low");
  const added = pool([draining, { week: [9000, 0] }]).map((row, i) =>
    i > 50
      ? row
      : { ...row, routes: row.routes.filter((r) => r.account === "account-0") }
  );
  assert.equal(forecast("claude", added, end + 14_000).state, "healthy");
});

test("accounts that were removed do no work", () => {
  const rows = pool([draining, draining, { week: [9000, 0] }]);
  const without = rows.map((row, i) =>
    i < rows.length - 1
      ? row
      : {
          ...row,
          routes: row.routes.filter((r) => r.account !== "account-2"),
        }
  );
  const { state } = forecast("claude", without, end + 14_000);
  assert.equal(state, "low");
});
