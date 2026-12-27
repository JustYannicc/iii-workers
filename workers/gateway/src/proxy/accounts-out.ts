// Accounts that are out although nothing is wrong with their reading, and why,
// as the proxy names them beside its inventory. Kept with that exact array, as
// usage-shape.ts does, and passed on by position, never by name.
import type { Route } from "pool-routing";

import type { ExpectedSlot } from "./client.ts";
import { readNamed } from "./named-accounts.ts";

export const accountsOutHeader = "x-pool-accounts-out";
/** Mirrored in the Python reader. */
const outReasons = ["empty_limit"] as const;

export interface AccountOut {
  /** The account's place in the deployment's accounts file, from one. */
  readonly position: number;
  readonly provider: string;
  /** `other` for the word of a later proxy. */
  readonly reason: (typeof outReasons)[number] | "other";
  /** When that ends by itself, in Unix milliseconds. */
  readonly until?: number;
  /** The provider gave no reset, so `until` is the end of a full period. */
  readonly estimated?: true;
  /** Only some of its models are out. */
  readonly partly?: true;
}

// A later proxy can say more. What this writer does not know it skips, so a
// new word never costs the list.
const parse = (detail: string) => {
  const [word, ...more] = detail.split(",");
  const until = more.find((each) => /^[1-9]\d{0,14}$/u.test(each));
  return {
    reason: outReasons.find((each) => each === word) ?? ("other" as const),
    ...(until !== undefined && { until: Number(until) }),
    ...(more.includes("estimated") && { estimated: true as const }),
    ...(more.includes("partly") && { partly: true as const }),
  };
};

const kept = new WeakMap<readonly Route[], readonly AccountOut[] | undefined>();
export const rememberAccountsOut = (
  routes: readonly Route[],
  raw: string | null,
  slots: readonly ExpectedSlot[]
) => {
  kept.set(routes, readNamed(raw, slots, parse));
};
/** Undefined if the proxy said nothing that could be understood. */
export const accountsOut = (routes: readonly Route[]) => kept.get(routes);
