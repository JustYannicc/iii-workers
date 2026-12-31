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
const codexModels = ["gpt-5"];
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

// Six days a week, twelve turns a day on each account, never two in one minute.
export const debits = (start) => {
  const loads = new Map();
  for (let d = 0; d < 28; d += 1) {
    if (d % 7 === 6) {
      continue;
    }
    for (let turn = 0; turn < 12; turn += 1) {
      for (const [i, slot] of accounts.entries()) {
        const models = modelsOf(slot.provider);
        loads.set(start + d * day + (8 * 60 + turn * 60 + i * 4) * minute, {
          ...slot,
          model: models[turn % Math.min(2, models.length)],
        });
      }
    }
  }
  return loads;
};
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

export function* observations(start, loads) {
  const used = new Map();
  for (let at = start; at < start + 4 * week; at += minute) {
    const load = loads.get(at);
    const routes = accounts.flatMap(({ account, provider }) => {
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
        connected: true,
        healthy: true,
        observedAt: at,
        windows,
      }));
    });
    yield { at, routes };
  }
}
