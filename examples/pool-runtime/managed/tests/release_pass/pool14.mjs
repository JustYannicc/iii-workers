// The pilot's size: ten Claude accounts with six limits each and four Codex accounts with two, 68 in all, and four weeks
// of what they did. Made-up names and figures. `weeksOf(seed, start)` gives one of these:
// - `size`: every account works, nothing special happens.
// - `dial`: the same work. Claude's answers are 26 to 66 seconds old as well, its requests are booked, its limits end at
//   any second, and nobody could read the first ChatGPT account in the minute in which its third week opens.
// - `waits`: the same work, but two accounts of each provider waited for hours after a refusal.
// - `unused`: the first Claude account was never used, so none of its limits ever shows a date.
export const minute = 60_000;
export const quarter = 15 * minute;
export const day = 1440 * minute;
export const week = 7 * day;
const session = 300 * minute;
const claudeModels = ["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"];
const codexModels = ["gpt-5", "gpt-5-codex"];
const claudeWindows = [
  "five_hour",
  "seven_day",
  "seven_day_opus",
  "seven_day_sonnet",
  "seven_day_oauth_apps",
  "seven_day_cowork",
];
export const accounts = [
  ..."abcdefghij"
    .split("")
    .map((letter) => ({ account: `claude-${letter}`, provider: "claude" })),
  ..."abcd"
    .split("")
    .map((letter) => ({ account: `codex-${letter}`, provider: "codex" })),
];
const claudeAccounts = accounts.filter(({ provider }) => provider === "claude");
const windowsOf = (provider) =>
  provider === "claude" ? claudeWindows : ["primary", "secondary"];
const periodOf = (name) =>
  name === "five_hour" || name === "primary" ? session : week;
export const limits = accounts.reduce(
  (total, { provider }) => total + windowsOf(provider).length,
  0
);
const seeds = {
  size: {},
  dial: { aged: true, unread: "codex-a" },
  waits: { waits: true },
  unused: { unused: "claude-a" },
};

// When a provider had refused an account, and until when. Two waited for hours with room in every limit, and two
// from five hours that had run empty until those ended.
const waitsFrom = (start) => {
  const at = (d, h, m = 0) => start + (d * 1440 + h * 60 + m) * minute;
  return [
    { account: "claude-c", from: at(8, 9), until: at(8, 12) },
    { account: "claude-e", from: at(16, 11, 36), until: at(16, 16) },
    { account: "codex-b", from: at(9, 14), until: at(9, 17) },
    { account: "codex-a", from: at(17, 13, 53), until: at(17, 17, 45) },
  ];
};
// Another account serves what a waiting one would have.
const instead = { "claude-c": "claude-d", "claude-e": "claude-f" };
// What empties the five hours of claude-e in twenty minutes, beside its own request.
const rush = (start, account, at) => {
  // On this day five hours begin at 11:00.
  const from = start + (16 * 1440 + 11 * 60 + 16) * minute;
  return account === "claude-e" && at >= from && at < from + 20 * minute;
};
const rushCost = (name) =>
  ({ five_hour: 470, seven_day: 59, seven_day_opus: 88 })[name] ?? 0;

// Six days a week, twelve turns a day on each Claude account, never two in one minute.
const claudeLoads = (start, { unused }, waits) => {
  const loads = new Map();
  for (let d = 0; d < 28; d += 1) {
    if (d % 7 === 6) {
      continue;
    }
    for (let turn = 0; turn < 12; turn += 1) {
      for (const [i, { account, provider }] of claudeAccounts.entries()) {
        if (account === unused) {
          continue;
        }
        const at = start + d * day + (8 * 60 + turn * 60 + i * 4) * minute;
        const resting = waits.some(
          (w) => w.account === account && at >= w.from && at < w.until
        );
        loads.set(at, {
          account: resting ? instead[account] : account,
          provider,
          model: claudeModels[turn % 2],
        });
      }
    }
  }
  return loads;
};
// Five large ChatGPT requests within five hours, six days a week: two on the first account, one on each other.
// Each week they come an hour later, so that a new week is seen to wait for its first use.
// Together they take 56 % of the four limits. Side by side they fit only while an account may hold two of them.
const codexDay = [
  [645, "a"],
  [650, "b"],
  [655, "c"],
  [705, "d"],
  [710, "a"],
];
const codexLoads = (start, { waits }) => {
  const loads = new Map();
  for (let d = 0; d < 28; d += 1) {
    if (d % 7 === 6) {
      continue;
    }
    for (const [i, [at, letter]] of codexDay.entries()) {
      const later = Math.floor(d / 7) * 60;
      loads.set(start + (d * 1440 + at + later) * minute, {
        account: `codex-${letter}`,
        provider: "codex",
        model: codexModels[(d + i) % 2],
        // The first request of this day takes 55 %, so the second one empties the five hours of its account.
        more: waits && d === 17 && i === 0 ? 1000 : 0,
      });
    }
  }
  return loads;
};
// The provider's side of a ChatGPT limit. Its clock starts with the first use, and until then every answer dates
// it one whole period ahead.
const codexCosts = { primary: 4500, secondary: 520 };
const codexLimit = (account, name) => {
  const periodMs = periodOf(name);
  let opened;
  let used = 0;
  const pass = (at) => {
    if (opened !== undefined && at >= opened + periodMs) {
      opened = undefined;
      used = 0;
    }
  };
  return {
    spend(at, more = 0) {
      pass(at);
      opened ??= at;
      used += codexCosts[name] + (periodMs === session ? more : 0);
    },
    read(at) {
      pass(at);
      return balance(account, name, {
        used,
        at,
        resetAt: (opened ?? Math.floor(at / 1000) * 1000) + periodMs,
      });
    },
  };
};
const balance = (account, name, { used, at, resetAt }) => ({
  bucket: `quota-${account}-${name}`,
  cadence: "fixed",
  kind: "quota",
  unit: "basis_points",
  limit: 10_000,
  remaining: 10_000 - used,
  shared: false,
  observedAt: at,
  periodMs: periodOf(name),
  resetAt,
});
const routesOf = ({ account, provider }, models, observedAt, windows) =>
  models.map((model) => ({
    account,
    model,
    provider,
    aliases: [],
    billing: "quota",
    restriction: null,
    maxStreams: 2,
    connected: true,
    healthy: true,
    observedAt,
    windows,
  }));
// ChatGPT's answer in a capture is up to 71 seconds old, never older than the one before.
const codexAnswer = (at) => at - (((at / minute) * 17) % 72) * 1000;
const codexRoutes = (loads) => {
  const slots = accounts
    .filter(({ provider }) => provider === "codex")
    .map((slot) => ({
      ...slot,
      limits: windowsOf("codex").map((name) => codexLimit(slot.account, name)),
    }));
  const pending = [...loads].map(([at, { account, more }], i) => ({
    account,
    more,
    at: at + 9000 + (i % 5) * 11_000,
  }));
  return (at) => {
    const answered = codexAnswer(at);
    while (pending.length > 0 && pending[0].at <= answered) {
      const request = pending.shift();
      const slot = slots.find(({ account }) => account === request.account);
      for (const each of slot.limits) {
        each.spend(request.at, request.more);
      }
    }
    return slots.flatMap((slot) =>
      routesOf(
        slot,
        codexModels,
        answered,
        slot.limits.map((each) => each.read(answered))
      )
    );
  };
};

// About a third of the session and 58 percent of the week, as basis points.
const claudeCost = (name, model) => {
  if (name === "five_hour") {
    return 600;
  }
  if (name === "seven_day") {
    return 80;
  }
  return model.includes(`-${name.slice("seven_day_".length)}-`) ? 120 : 0;
};
// Claude's periods follow each other without a gap. In an aged seed each account's end at a second of its own, an
// answer in a capture is 26 to 66 seconds old, and a request shows in the first answer after its own end.
const claudeAnswer = (at) => at - (26 + (((at / minute) * 17) % 41)) * 1000;
const claudeRoutes = (start, loads, { aged, unused }, waits) => {
  const used = new Map();
  const pending = [...loads].map(([at, load], i) => ({
    ...load,
    at: aged ? at + 9000 + (i % 5) * 11_000 : at,
  }));
  return (at) => {
    const answered = aged ? claudeAnswer(at) : at;
    const now = [];
    while (pending.length > 0 && pending[0].at <= answered) {
      now.push(pending.shift());
    }
    return claudeAccounts.flatMap((slot, i) => {
      const { account } = slot;
      const windows = claudeWindows.map((name) => {
        const periodMs = periodOf(name);
        const first = start + (aged ? ((i * 17 + 13) % 60) * 1000 : 0);
        const periodAt = (time) => Math.floor((time - first) / periodMs);
        const period = periodAt(answered);
        const own = `${account}-${name}`;
        const before = used.get(own);
        const spent =
          (before?.period === period ? before.spent : 0) +
          now
            .filter((load) => load.account === account && periodAt(load.at) === period)
            .reduce((sum, { model }) => sum + claudeCost(name, model), 0) +
          (waits.length > 0 && rush(start, account, at) ? rushCost(name) : 0);
        used.set(own, { period, spent });
        return balance(account, name, {
          used: spent,
          at: answered,
          resetAt: account === unused ? null : first + (period + 1) * periodMs,
        });
      });
      return routesOf(slot, claudeModels, answered, windows);
    });
  };
};

// What the pool has booked at a capture. One request runs in the minute before each debit, another ends five
// minutes after it without any use of its own.
const bookingsOf = (loads) => (at) => {
  const booked = ({ account, provider, model }, settledAt) =>
    windowsOf(provider)
      .filter((name) => provider === "codex" || claudeCost(name, model) > 0)
      .map((name) => ({
        amount: 100,
        bucket: `quota-${account}-${name}`,
        metered: false,
        provider,
        resetAt: 0,
        settledAt,
        unit: "basis_points",
      }));
  const running = loads.get(at + minute);
  const ended = loads.get(at - 5 * minute);
  return {
    streams: running
      ? [
          {
            provider: running.provider,
            account: running.account,
            count: 1,
            retryAt: 0,
          },
        ]
      : [],
    charges: [
      ...(running ? booked(running, null) : []),
      ...(ended ? booked(ended, at) : []),
    ],
  };
};
export const weeksOf = (seed, start) => {
  const wanted = seeds[seed];
  if (wanted === undefined) {
    throw new Error("No such seed");
  }
  const waits = wanted.waits ? waitsFrom(start) : [];
  const claude = claudeLoads(start, wanted, waits);
  const codex = codexLoads(start, wanted);
  const [openedThird] = [...codex.keys()].filter((at) => at >= start + 2 * week);
  return {
    /** Every request by its minute. */
    loads: new Map([...claude, ...codex].toSorted(([a], [b]) => a - b)),
    counts: { claude: claude.size, codex: codex.size },
    /** Accounts that a provider had refused, with the time until which the pool leaves them alone. */
    waitingAt: (at) => waits.filter((w) => at >= w.from && at < w.until),
    /** A limit that ended since the answer leaves the account without balances until the next one. */
    isCurrent: (route, at) =>
      !(route.account === wanted.unread && at === openedThird + minute) &&
      route.windows.every(({ resetAt }) => resetAt === null || resetAt > at),
    bookingsAt: bookingsOf(wanted.aged ? new Map([...claude, ...codex]) : codex),
    *observations() {
      const claudeAt = claudeRoutes(start, claude, wanted, waits);
      const codexAt = codexRoutes(codex);
      for (let at = start; at < start + 4 * week; at += minute) {
        yield { at, routes: [...claudeAt(at), ...codexAt(at)] };
      }
    },
  };
};
