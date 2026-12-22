import type { Route } from "pool-routing";

export const usageHeader = "x-pool-usage-shape";
const providers = ["claude", "codex"] as const;
const warnings = {
  claude: [
    "invalid_usage",
    "extra_usage_enabled",
    "unknown_field",
    "unknown_exhausted",
    "conflicting_windows",
  ],
  codex: ["invalid_usage", "additional_limit", "additional_blocked"],
} as const;

type Provider = (typeof providers)[number];
export interface UsageCheck {
  readonly checked: readonly Provider[];
  readonly codes: readonly string[];
}
const invalid: UsageCheck = { checked: [], codes: ["invalid_header"] };

// Discard the entire header on a bad token, even after a valid provider.
const decode = (raw: string): UsageCheck => {
  if (raw.length > 256) {
    return invalid;
  }
  const fields = raw.split(";");
  if (fields.length !== 3 || fields[0] !== "v1") {
    return invalid;
  }
  const checked: Provider[] = [];
  const codes: string[] = [];
  for (const [index, provider] of providers.entries()) {
    const field = fields[index + 1];
    const prefix = `${provider}=`;
    if (field?.startsWith(prefix) !== true) {
      return invalid;
    }
    const [state, ...tokens] = field.slice(prefix.length).split(",");
    if (state === "checked") {
      checked.push(provider);
    } else if (state !== "unchecked") {
      return invalid;
    }
    const allowed: readonly string[] = warnings[provider];
    for (const token of tokens) {
      const code = `${provider}_${token}`;
      if (!allowed.includes(token) || codes.includes(code)) {
        return invalid;
      }
      codes.push(code);
    }
  }
  return { checked, codes };
};

// A shared read can have several subscribers. Keep diagnostics with that
// exact array, outside route data, captures and forwarded responses.
const checks = new WeakMap<readonly Route[], UsageCheck>();
export const rememberUsageCheck = (
  routes: readonly Route[],
  raw: string | null
) => {
  if (raw !== null) {
    checks.set(routes, decode(raw));
  }
};
export const usageCheck = (routes: readonly Route[]) => checks.get(routes);
