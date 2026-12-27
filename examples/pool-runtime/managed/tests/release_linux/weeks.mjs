// Two private Codex subscriptions, each with six equal requests per week.
// Stagger them by an hour so each active minute carries just one turn.
export const minute = 60_000;
export const quarter = 15 * minute;
export const day = 1440 * minute;
export const week = 7 * day;
const short = 300 * minute;
const slots = ["a1", "a2"];
// What each request takes, in points of 10,000. The two limits are percentages of
// different ceilings, so one request costs different points in each.
const costs = { primary: 2300, secondary: 925 };
// When in its minute each account's request ends.
const seconds = { a1: 13_000, a2: 41_000 };

export function debits(start) {
  const loads = new Map();
  for (let d = 0; d < 28; d += 1) {
    if (d % 7 === 6) continue;
    for (const [i, slot] of slots.entries()) {
      loads.set(start + d * day + (10 + i) * 60 * minute, slot);
    }
  }
  return loads;
}

// The provider's side of one limit. Its clock starts with the first use. Until
// then every answer dates it one whole period ahead.
function limit(account, name, periodMs) {
  let opened;
  let used = 0;
  const pass = (at) => {
    if (opened !== undefined && at >= opened + periodMs) {
      opened = undefined;
      used = 0;
    }
  };
  return {
    spend(at) {
      pass(at);
      opened ??= at;
      used += costs[name];
    },
    read(at) {
      pass(at);
      return {
        bucket: `proof-${account}-${name}`,
        cadence: "fixed",
        kind: "quota",
        unit: "basis_points",
        limit: 10_000,
        remaining: 10_000 - used,
        shared: false,
        observedAt: at,
        periodMs,
        resetAt: (opened ?? Math.floor(at / 1000) * 1000) + periodMs,
      };
    },
  };
}

// A capture holds an answer up to 71 seconds old, never one older than the last.
export function* observations(start, loads) {
  const accounts = slots.map((account) => ({
    account,
    limits: [
      limit(account, "primary", short),
      limit(account, "secondary", week),
    ],
  }));
  const pending = [...loads].map(([at, account]) => ({
    account,
    at: at + seconds[account],
  }));
  for (let i = 0; i < (4 * week) / minute; i += 1) {
    const at = start + i * minute;
    const answered = at - ((i * 17) % 72) * 1000;
    while (pending.length > 0 && pending[0].at <= answered) {
      const request = pending.shift();
      const own = accounts.find((row) => row.account === request.account);
      for (const each of own.limits) {
        each.spend(request.at);
      }
    }
    const routes = accounts.map(({ account, limits }) => ({
      account,
      model: "gpt-5",
      provider: "codex",
      billing: "quota",
      restriction: null,
      maxStreams: 2,
      connected: true,
      healthy: true,
      observedAt: answered,
      windows: limits.map((each) => each.read(answered)),
    }));
    yield { at, answered, routes };
  }
}

// What the Gateway has booked at a capture. A request runs in the minute before
// each debit. Another one ends five minutes after it, when every answer already
// shows the debit. The next answer covers it and shows no use, so its whole
// booking comes back.
export function bookings(at, loads) {
  const booked = (account, settledAt) =>
    ["primary", "secondary"].map((name) => ({
      amount: 100,
      bucket: `proof-${account}-${name}`,
      metered: false,
      provider: "codex",
      resetAt: 0,
      settledAt,
      unit: "basis_points",
    }));
  const running = loads.get(at + minute);
  const ended = loads.get(at - 5 * minute);
  return {
    streams: running
      ? [{ provider: "codex", account: running, count: 1, retryAt: 0 }]
      : [],
    charges: [
      ...(running ? booked(running, null) : []),
      ...(ended ? booked(ended, at) : []),
    ],
  };
}

// A limit that ended since the answer leaves the account without balances.
export const current = (route, at) =>
  route.windows.every((window) => window.resetAt > at);
