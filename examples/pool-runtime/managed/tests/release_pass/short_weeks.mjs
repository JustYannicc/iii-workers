// Three made-up Claude subscriptions with two models, over four closed weeks that three people shared.
// "short": the accounts are nearly used up each week. "large": about half as much, and one reading of the third
// week shows 86 % of five hours at once.
export const minute = 60_000;
export const quarter = 15 * minute;
export const day = 1440 * minute;
export const week = 7 * day;
const session = 300 * minute;
export const slots = ["a1", "a2", "a3"];
export const models = ["claude-opus-5-6", "claude-sonnet-5-6"];
export const windows = { five_hour: session, seven_day: week };
// What each request takes, in points of 10,000.
export const costs = {
  short: { five_hour: 468, seven_day: 78 },
  large: { five_hour: 258, seven_day: 43 },
};
// The one large request, on the tenth working hour of this account's day.
export const large = { slot: "a2", day: 16, turn: 19, five_hour: 8600 };
// When in its minute a request of each account ends. Its five hours begin then, and end at that second too.
const seconds = { a1: 13_000, a2: 29_000, a3: 47_000 };
// Each account's week ends at a time of its own, never beside a request.
const ends = { a1: 27.3 * 60, a2: 75.6 * 60, a3: 123.9 * 60 };

// Twenty requests a day on each account from 08:00 on, one every 36 minutes, never two in one minute. No Sunday.
export const debits = (start) => {
  const loads = new Map();
  for (let d = 0; d < 28; d += 1) {
    if (d % 7 === 6) continue;
    for (let turn = 0; turn < 20; turn += 1) {
      for (const [i, account] of slots.entries()) {
        const at = start + d * day + (8 * 60 + turn * 36 + i * 5) * minute;
        loads.set(at, { account, day: d, model: models[turn % 2], turn });
      }
    }
  }
  return loads;
};

const costOf = (seed, name, { account, day: d, turn }) =>
  seed === "large" &&
  name === "five_hour" &&
  account === large.slot &&
  d === large.day &&
  turn === large.turn
    ? large.five_hour
    : costs[seed][name];

// The provider's side of one limit. Five hours begin with their first use and have no date before it. A week ends at
// a fixed time.
const counter = (start, account, name) => {
  const periodMs = windows[name];
  const first = start + Math.round(ends[account]) * minute + seconds[account];
  let resetAt = name === "seven_day" ? first : null;
  let used = 0;
  const pass = (at) => {
    if (resetAt === null || at < resetAt) return;
    used = 0;
    resetAt = name === "seven_day" ? resetAt + periodMs : null;
  };
  return {
    spend(at, points) {
      pass(at);
      resetAt ??= at + periodMs;
      used += points;
    },
    read(at) {
      pass(at);
      return {
        bucket: `proof-${account}-${name}`,
        cadence: "fixed",
        kind: "quota",
        limit: 10_000,
        observedAt: at,
        periodMs,
        remaining: 10_000 - used,
        resetAt,
        shared: false,
        unit: "basis_points",
      };
    },
  };
};

// A capture holds an answer that is 26 to 66 seconds old, never one older than the last.
export function* observations(start, loads, seed) {
  const accounts = slots.map((account) => ({
    account,
    limits: Object.keys(windows).map((name) => ({
      name,
      ...counter(start, account, name),
    })),
  }));
  const pending = [...loads].map(([at, load]) => ({
    ...load,
    at: at + seconds[load.account],
  }));
  for (let i = 0; i < (4 * week) / minute; i += 1) {
    const at = start + i * minute;
    const answered = at - (26 + ((i * 17) % 41)) * 1000;
    while (pending.length > 0 && pending[0].at <= answered) {
      const request = pending.shift();
      const own = accounts.find((row) => row.account === request.account);
      for (const each of own.limits)
        each.spend(request.at, costOf(seed, each.name, request));
    }
    const routes = accounts.flatMap(({ account, limits }) => {
      const read = limits.map((each) => each.read(answered));
      return models.map((model) => ({
        account,
        model,
        provider: "claude",
        billing: "quota",
        restriction: null,
        maxStreams: 2,
        connected: true,
        healthy: true,
        observedAt: answered,
        windows: read,
      }));
    });
    yield { at, answered, routes };
  }
}

// What the Gateway has booked at a capture. A request runs in the minute before each debit. Another one ends five
// minutes after it without any use of its own, so its whole booking comes back.
export const bookings = (at, loads) => {
  const booked = (account, settledAt) =>
    Object.keys(windows).map((name) => ({
      amount: 100,
      bucket: `proof-${account}-${name}`,
      metered: false,
      provider: "claude",
      resetAt: 0,
      settledAt,
      unit: "basis_points",
    }));
  const running = loads.get(at + minute)?.account;
  const ended = loads.get(at - 5 * minute)?.account;
  return {
    streams: running
      ? [{ provider: "claude", account: running, count: 1, retryAt: 0 }]
      : [],
    charges: [
      ...(running ? booked(running, null) : []),
      ...(ended ? booked(ended, at) : []),
    ],
  };
};

// A limit that ended since the answer leaves the account without balances in that minute.
export const current = (route, at) =>
  route.windows.every(({ resetAt }) => resetAt === null || resetAt > at);
