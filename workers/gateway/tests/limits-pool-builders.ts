// Pool readings for the limits tests, built from accounts in the shape gateway::accounts::list
// gives them (windows as limits.ts reads them from the vendor's headers). Every figure is invented.
import { present } from "../src/fields.ts";
import type { PoolAccount, PoolReading } from "../src/limits-pool.ts";

export const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const OBSERVED = Date.parse("2026-12-20T11:59:30.000Z");
const VENDOR_AT = "2026-12-20T11:50:00.000Z";

export const OPUS = "claude-opus-5-5";
export const FABLE = "claude-fable-5-2";

type Window = PoolAccount["limits"]["windows"][number];

/** A window as the vendor reported it; spent (rejected) at 100 % unless a status is given. */
export const win = (
  name: string,
  used: number,
  resetsAt: string | undefined,
  options: { readonly status?: string; readonly minutes?: number } = {}
): Window => ({
  leftPercent: Math.max(0, 100 - used),
  name,
  status: options.status ?? (used >= 100 ? "rejected" : "allowed"),
  usedPercent: used,
  ...present({ resetsAt, windowMinutes: options.minutes }),
});

export const limits = (...windows: Window[]) => ({
  observedAt: VENDOR_AT,
  signals: {},
  windows,
});

const remaining = (retryAt: string) =>
  Math.max(0, Math.round((Date.parse(retryAt) - NOW) / 1000));

export const credentialQuota = (retryAt: string) => ({
  reason: "credential_quota",
  remainingSeconds: remaining(retryAt),
  retryAt,
  scope: "credential",
});

export const modelCooldown = (
  model: string,
  reason: string,
  retryAt: string
) => ({
  model,
  reason,
  remainingSeconds: remaining(retryAt),
  retryAt,
  scope: "model",
});

interface AccountSpec {
  readonly kind?: string;
  /** Down for the proxy: status error, not available. */
  readonly down?: boolean;
  readonly enabled?: boolean;
  readonly cooldowns?: PoolAccount["cooldowns"];
  readonly windows?: readonly Window[];
  readonly modelLimits?: Readonly<Record<string, readonly Window[]>>;
  readonly email?: string;
  readonly plan?: string;
  /** The account's proxy-routed models; null when unreadable. */
  readonly models: readonly string[] | null;
}

/** A stand-in index: a hash-like id, as the proxy gives one. */
const indexOf = (handle: string) =>
  `${handle.toLowerCase().padEnd(4, "0")}9f3c2e7d1b6a`;

export const account = (handle: string, spec: AccountSpec): PoolAccount => {
  const kind = spec.kind ?? "claude";
  const index = indexOf(handle);
  const down = spec.down ?? false;
  return {
    available: !down,
    cooldowns: spec.cooldowns ?? [],
    enabled: spec.enabled ?? true,
    index,
    kind,
    label: `${kind}-${index.slice(0, 6)}`,
    limits: limits(...(spec.windows ?? [])),
    modelLimits: Object.fromEntries(
      Object.entries(spec.modelLimits ?? {}).map(([model, windows]) => [
        model,
        limits(...windows),
      ])
    ),
    status: down ? "error" : "active",
    ...present({ email: spec.email, plan: spec.plan }),
  };
};

/** A reading of these accounts with their model lists, by handle. */
export const reading = (
  specs: Readonly<Record<string, AccountSpec>>,
  observedAt = OBSERVED
): PoolReading => {
  const entries = Object.entries(specs);
  return {
    accounts: entries.map(([handle, spec]) => account(handle, spec)),
    instance: "main",
    modelsByAccount: new Map(
      entries.map(([handle, spec]) => [indexOf(handle), spec.models])
    ),
    observedAt,
  };
};
