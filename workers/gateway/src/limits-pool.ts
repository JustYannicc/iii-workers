// The gateway's own reading of the pool behind the front door, which `GET /v1/iii/limits` is
// answered from: the accounts as gateway::accounts::list gives them, and each account's
// proxy-routed models.
import type { Account } from "./contracts.ts";

/**
 * One account as gateway::accounts::list gives it. `email` stands for the vendor subscription
 * behind it: two accounts with the same one share an allowance. It never leaves the worker.
 */
export type PoolAccount = typeof Account.Type;

export interface PoolReading {
  /** The instance it was read from. */
  readonly instance: string;
  /** When the proxy listed its accounts, in milliseconds. */
  readonly observedAt: number;
  readonly accounts: readonly PoolAccount[];
  /** Each account's models (`auth-files/models`), by index; null when unread or unreadable. */
  readonly modelsByAccount: ReadonlyMap<string, readonly string[] | null>;
}

/** The account's model list: null when it was not read or could not be. */
export const modelsOf = (reading: PoolReading, account: PoolAccount) =>
  reading.modelsByAccount.get(account.index) ?? null;

/** The enabled accounts whose list names the model. */
export const eligibleFor = (reading: PoolReading, model: string) =>
  reading.accounts.filter(
    (account) =>
      account.enabled && (modelsOf(reading, account)?.includes(model) ?? false)
  );

/** The enabled accounts whose list is unread or unreadable: any of them might serve any model. */
export const unreadAccounts = (reading: PoolReading) =>
  reading.accounts.filter(
    (account) => account.enabled && modelsOf(reading, account) === null
  );

/** An instant as milliseconds; undefined for none. */
export const msOf = (instant: string | undefined) => {
  if (instant === undefined) {
    return;
  }
  const ms = Date.parse(instant);
  return Number.isFinite(ms) ? ms : undefined;
};

export const isoOf = (ms: number) => new Date(ms).toISOString();
