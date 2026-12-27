import { hasQuotaLeft } from "pool-routing/claude-windows";

import type { Aliases } from "./aliases.ts";
import { servedKey } from "./incidents.ts";
import type { Signal } from "./incidents.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS, paidUsage } from "./readings.ts";
import type { RouteReading } from "./readings.ts";
import type { Status } from "./report.ts";

/** Nothing is known of any account. */
export const noAccounts = {
  connected: new Set<string>(),
  withdrawn: new Set<string>(),
} as const;

const serves = ({ connected, healthy, model, windows }: RouteReading) =>
  connected &&
  healthy &&
  hasQuotaLeft(
    model,
    windows.map(({ claudeWindow: name, remaining, shared }) => ({
      name,
      remaining,
      shared,
    }))
  );

const held = (
  { hold, provider }: RouteReading,
  key: string
): Signal | undefined => {
  if (hold?.kind === paidUsage) {
    return {
      provider,
      kind: paidUsage,
      key,
      severity: "warning",
      details:
        "Left out: use beyond this account's plan would be paid. Turn that off at the provider.",
    };
  }
  return hold?.kind === "needs_reconciliation" && hold.occurrence !== undefined
    ? {
        provider,
        kind: "disconnected",
        key,
        severity: "critical",
        occurrence: hold.occurrence,
        details:
          "Credential renewal was interrupted. Disconnect it with pools admin disconnect, then sign in again.",
      }
    : undefined;
};

/** What the latest reading says of each account, by its incident key, and of
 * providers that none of them serves. */
export const accountSignals = (
  names: Pick<Aliases, "incident">,
  routes: readonly RouteReading[],
  providers: Status["providers"],
  now: number
) => {
  const signals: Signal[] = [];
  const connected = new Set<string>();
  // Disconnected by an administrator on purpose: one audit record, then
  // quiet. No disconnect alarm, and an earlier one closes without a notice.
  const withdrawn = new Set<string>();
  const leftOut = new Set<string>();
  for (const group of Map.groupBy(routes, (r) =>
    JSON.stringify([r.provider, r.account])
  ).values()) {
    const [first] = group;
    if (
      !first ||
      group.some(
        (r) =>
          r.observedAt > now || now - r.observedAt >= DEFAULT_MAX_SAMPLE_GAP_MS
      )
    ) {
      continue;
    }
    const { provider } = first;
    const key = names.incident(provider, first.account);
    if (first.hold) {
      if (first.hold.kind === "admin_disconnected") {
        withdrawn.add(key);
      } else if (first.hold.kind === paidUsage) {
        leftOut.add(provider);
      }
      const signal = held(first, key);
      if (signal) {
        signals.push(signal);
      }
    } else if (group.some((r) => r.connected)) {
      connected.add(key);
      // Back, but used up: people still get no answer from it.
      if (group.some(serves)) {
        connected.add(servedKey(provider));
      }
    } else {
      signals.push({
        provider,
        kind: "disconnected",
        key,
        severity: "critical",
        details: "Check the account connection in Models.",
      });
    }
  }
  // Nobody decided that a whole provider is out. The readings are fine then,
  // so this is no fault of theirs, but people get no answer.
  for (const { provider, state } of providers) {
    if (state === "disconnected" && leftOut.has(provider)) {
      signals.push({
        provider,
        kind: paidUsage,
        key: servedKey(provider),
        severity: "critical",
        details:
          "No account of this provider serves. At least one is left out because use beyond its plan would be paid.",
      });
    }
  }
  return { signals, connected, withdrawn };
};
