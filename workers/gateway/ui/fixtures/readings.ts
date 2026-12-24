// Readings of different ages, and labs whose provider sends no limits. Every figure is made up.
import type { Account } from "../src/types.ts";
import { fixtureAccounts, stamp } from "./usage-rows.ts";

const hour = 3_600_000;

/** How long ago each lab's accounts were read, in hours. */
const ages = new Map([
  ["claude", [3, 26, 3]],
  ["codex", [0.1, 0.1, 50]],
]);

const aged = (account: Account, hours: number): Account => ({
  ...account,
  limits: { ...account.limits, observedAt: stamp(-hours * hour) },
});

/** Used up, so it takes no requests until its week resets and is not read meanwhile. */
const cooling = (account: Account, hours: number): Account => {
  const retryAt = stamp(20 * hour);
  const old = aged(account, hours);
  return {
    ...old,
    available: false,
    cooldowns: [
      {
        reason: "quota",
        remainingSeconds: 20 * 3600,
        retryAt,
        scope: "credential",
      },
    ],
    limits: {
      ...old.limits,
      windows: [{ leftPercent: 0, name: "7d", resetsAt: retryAt }],
    },
    nextRetryAt: retryAt,
  };
};

const noLimits = (index: string, person: string): Account => ({
  available: true,
  cooldowns: [],
  email: `${person}@example.com`,
  enabled: true,
  index,
  kind: "antigravity",
  label: index,
  limits: { signals: {}, windows: [] },
  modelLimits: {},
  status: "active",
});

/** Most accounts read just now; the used-up ones cool down and were last read days ago. */
export const coolingReadings: readonly Account[] = [
  ...fixtureAccounts.map((account, position) => {
    if (position === 1) {
      return cooling(account, 119);
    }
    if (position === 4) {
      return cooling(account, 73);
    }
    return position === 5 ? cooling(account, 42) : account;
  }),
  noLimits("fixture-9", "sasha"),
];

const seen = new Map<string, number>();

export const oldReadings: readonly Account[] = [
  ...fixtureAccounts.map((account) => {
    const position = seen.get(account.kind) ?? 0;
    seen.set(account.kind, position + 1);
    const hours = ages.get(account.kind)?.[position];
    return hours === undefined ? account : aged(account, hours);
  }),
  noLimits("fixture-9", "sasha"),
];
