// The pilot's size: ten Claude accounts with six limits each and four Codex accounts with two, 68 in all.
// Made-up names and figures.
export const minute = 60_000;
export const quarter = 15 * minute;
export const day = 1440 * minute;
export const week = 7 * day;
const session = 300 * minute;
const claudeModels = [
  "claude-opus-5-6",
  "claude-sonnet-5-6",
  "claude-haiku-5-5",
];
const codexModels = ["gpt-5", "gpt-5-codex"];
export const claudeWindows = [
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
export const modelsOf = (provider) =>
  provider === "claude" ? claudeModels : codexModels;
export const windowsOf = (provider) =>
  provider === "claude" ? claudeWindows : ["primary", "secondary"];
const periodOf = (name) =>
  name === "five_hour" || name === "primary" ? session : week;
export const limits = accounts.reduce(
  (total, { provider }) => total + windowsOf(provider).length,
  0
);

// One Claude account that was signed out for two days in the third week, and is signed in again since.
export const lostAccount = (start) => {
  const from = start + Math.round((2.4 * week) / minute) * minute;
  return { account: "claude-b", from, until: from + 2880 * minute };
};
const isLost = (lost, account, at) =>
  lost?.account === account && at >= lost.from && at < lost.until;

// Six days a week, twelve turns a day on each account, never two in one minute.
export const debits = (start, lost) => {
  const loads = new Map();
  for (let d = 0; d < 28; d += 1) {
    if (d % 7 === 6) {
      continue;
    }
    for (let turn = 0; turn < 12; turn += 1) {
      for (const [i, slot] of accounts.entries()) {
        if (slot.provider === "codex") {
          continue;
        }
        const models = modelsOf(slot.provider);
        const at = start + d * day + (8 * 60 + turn * 60 + i * 4) * minute;
        // Nothing runs on an account that is signed out.
        if (isLost(lost, slot.account, at)) {
          continue;
        }
        loads.set(at, {
          ...slot,
          model: models[turn % Math.min(2, models.length)],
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
export const codexDebits = (start) => {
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
    spend(at) {
      pass(at);
      opened ??= at;
      used += codexCosts[name];
    },
    read(at) {
      pass(at);
      return {
        bucket: `quota-${account}-${name}`,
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
};
// The answer in a capture is up to 71 seconds old, never older than the one before.
const answerOf = (at) => at - (((at / minute) * 17) % 72) * 1000;
const codexRoutes = (start) => {
  const slots = accounts
    .filter(({ provider }) => provider === "codex")
    .map((slot) => ({
      ...slot,
      limits: windowsOf("codex").map((name) => codexLimit(slot.account, name)),
    }));
  const pending = [...codexDebits(start)].map(([at, { account }], i) => ({
    account,
    at: at + 9000 + (i % 5) * 11_000,
  }));
  return (at) => {
    const answered = answerOf(at);
    while (pending.length > 0 && pending[0].at <= answered) {
      const request = pending.shift();
      const slot = slots.find(({ account }) => account === request.account);
      for (const each of slot.limits) {
        each.spend(request.at);
      }
    }
    return slots.flatMap(({ account, provider, limits: own }) => {
      const windows = own.map((each) => each.read(answered));
      return codexModels.map((model) => ({
        account,
        model,
        provider,
        aliases: [],
        billing: "quota",
        restriction: null,
        maxStreams: 2,
        connected: true,
        healthy: true,
        observedAt: answered,
        windows,
      }));
    });
  };
};
// What the pool has booked at a capture. One request runs in the minute before each debit, another ends five
// minutes after it without any use of its own.
export const codexBookings = (at, loads) => {
  const booked = ({ account }, settledAt) =>
    windowsOf("codex").map((name) => ({
      amount: 100,
      bucket: `quota-${account}-${name}`,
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
      ? [
          {
            provider: "codex",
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
// A limit that ended since the answer leaves a ChatGPT account without balances.
export const current = (route, at) =>
  route.provider !== "codex" ||
  route.windows.every(({ resetAt }) => resetAt > at);
// About a third of the session and 58 percent of the week, as basis points.
const cost = (name, model) => {
  if (periodOf(name) === session) {
    return 600;
  }
  if (name === "seven_day" || name === "secondary") {
    return 80;
  }
  return model.includes(`-${name.slice("seven_day_".length)}-`) ? 120 : 0;
};

export function* observations(start, loads, lost) {
  const used = new Map();
  const codexAt = codexRoutes(start);
  for (let at = start; at < start + 4 * week; at += minute) {
    const load = loads.get(at);
    const claude = accounts.filter(({ provider }) => provider === "claude");
    const own = claude.flatMap(({ account, provider }) => {
      const windows = windowsOf(provider).map((name) => {
        const periodMs = periodOf(name);
        const bucket = `quota-${account}-${name}`;
        const elapsed = (at - start) % periodMs;
        const spent =
          (elapsed === 0 ? 0 : (used.get(bucket) ?? 0)) +
          (load?.account === account ? cost(name, load.model) : 0);
        used.set(bucket, spent);
        return {
          bucket,
          cadence: "fixed",
          kind: "quota",
          unit: "basis_points",
          limit: 10_000,
          remaining: 10_000 - spent,
          shared: false,
          observedAt: at,
          periodMs,
          resetAt: at - elapsed + periodMs,
        };
      });
      return modelsOf(provider).map((model) => ({
        account,
        model,
        provider,
        aliases: [],
        billing: "quota",
        restriction: null,
        maxStreams: 2,
        connected: !isLost(lost, account, at),
        healthy: !isLost(lost, account, at),
        observedAt: at,
        // Its limits go on and refill meanwhile. Nobody can read them.
        windows: isLost(lost, account, at) ? [] : windows,
      }));
    });
    yield { at, routes: [...own, ...codexAt(at)] };
  }
}
