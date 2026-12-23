// Which Google account google-health::health::pull reads next. Connect lists the suite's accounts;
// the ones with Google Health turned on are read one at a time, in name order, each from its own
// state in the cursor, and a round ends after the last one. An account waiting for a person to
// sign in is passed over while others can be read.
import { isServiceAccount, listAccounts } from "connect/contracts";
import { Effect } from "effect";
import { PullRefused } from "health/contracts";
import { call } from "iii-effect";

import type { States } from "./cursor.ts";
import type { Building } from "./points.ts";
import { service } from "./service.ts";

/** The suite connect keeps Google Health's own sign-ins under. */
const SUITE = "google-health";

/** The accounts the pull can read, and the ones waiting for a person. */
export interface Listed {
  /** Connected accounts with Google Health on, by name. */
  readonly ready: readonly string[];
  /** Accounts with Google Health on that wait for a person, with connect's reason and link. */
  readonly waiting: readonly {
    readonly account: string;
    readonly reason: string;
    readonly sign_in_url?: string;
  }[];
  /** The account connect uses when none is named, for when no account has Google Health on. */
  readonly fallback: string | undefined;
}

/** Connect's accounts with Google Health turned on. */
export const listed = call(listAccounts, { service: SUITE }).pipe(
  Effect.mapError(
    ({ message }) =>
      new PullRefused({ reason: `connect did not answer: ${message}` })
  ),
  Effect.map(({ accounts: rows }): Listed => {
    const accounts = rows.filter(isServiceAccount);
    const on = accounts
      .filter((each) => each.services.includes(service.id))
      .toSorted((a, b) => a.account.localeCompare(b.account));
    return {
      fallback: accounts.find((each) => each.default)?.account,
      ready: on
        .filter((each) => each.status === "connected")
        .map((each) => each.account),
      waiting: on
        .filter((each) => each.status !== "connected")
        .map((each) => {
          const waits: Building<Listed["waiting"][number]> = {
            account: each.account,
            reason: each.reason ?? "it needs a person to sign in again",
          };
          if (each.sign_in_url !== undefined) {
            waits.sign_in_url = each.sign_in_url;
          }
          return waits;
        }),
    };
  })
);

/** The account a pull reads: the one the cursor is on, else the next after it, else the first. */
export const pick = (ready: readonly string[], at: string | undefined) => {
  if (at === undefined) {
    return ready[0];
  }
  return ready.includes(at)
    ? at
    : (ready.find((name) => name.localeCompare(at) > 0) ?? ready[0]);
};

/** The account after `name` in this round; undefined when it was the last. */
export const after = (ready: readonly string[], name: string) =>
  ready.find((each) => each.localeCompare(name) > 0);

/** What a PullRefused says: the reason, and the link when a person must act. */
export interface Refusal {
  readonly reason: string;
  sign_in_url?: string;
}

/** The pull's refusal when every account with Google Health on waits for a person. */
export const noneReady = ({ ready, waiting }: Listed) => {
  const [first] = waiting;
  let refused: PullRefused | undefined;
  if (ready.length === 0 && first !== undefined) {
    const refusal: Refusal = {
      reason: `No Google account with Google Health on can be read: ${first.account} waits, ${first.reason}.`,
    };
    if (first.sign_in_url !== undefined) {
      refusal.sign_in_url = first.sign_in_url;
    }
    refused = new PullRefused(refusal);
  }
  return refused;
};

/**
 * The states to write back: the pull moved on to `next` (a round over starts again at the
 * first), and no state kept for an account that no longer has Google Health on.
 */
export const settle = (
  states: States,
  { ready, waiting }: Listed,
  next: string | undefined
): States => {
  const on = new Set([...ready, ...waiting.map((each) => each.account)]);
  const accounts =
    ready.length === 0
      ? states.accounts
      : Object.fromEntries(
          Object.entries(states.accounts).filter(([name]) => on.has(name))
        );
  return next === undefined || ready.length === 0
    ? { accounts }
    : { accounts, at: next };
};
