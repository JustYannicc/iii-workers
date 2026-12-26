// What came of asking again about an account's website sign-in (connect::accounts::web-check), kept
// for that account alone, and for how long it is true.
import type { webCheckFn } from "../../src/contracts.ts";
import type { Account } from "./suites.ts";

/** What a check said that did not confirm the sign-in. */
export interface Heard {
  readonly said: string;
  /** When the sign-in it was asked about was kept; a web-sessions from before does not say. */
  readonly since: string | undefined;
  readonly state: (typeof webCheckFn.output.Type)["state"] | "failed";
}

export interface AskedAgain {
  readonly busy: boolean;
  readonly heard?: Heard;
}

export type AskedAgains = Readonly<Record<string, AskedAgain>>;

export const askedKey = (suite: string, account: string): string =>
  JSON.stringify([suite, account]);

/** Whether what a check said of an account's sign-in is still so by a list read since. */
const isStillSo = (
  { since, state }: Heard,
  account: Account | undefined
): boolean => {
  // Another sign-in takes the place of the one it was about.
  if (account === undefined || account.signing_in !== undefined) {
    return false;
  }
  const { kept_sign_in: kept, not_confirmed: isUnconfirmed, status } = account;
  // There is still that one to ask about, or the list is from before the answer: connect's own may
  // say for a moment longer that the check goes on.
  if (kept !== undefined) {
    return kept.since === since;
  }
  if (state === "dropped") {
    return status === "connected";
  }
  if (state === "needs_sign_in") {
    return status === "needs_sign_in";
  }
  return since === undefined && isUnconfirmed === true;
};

/** What is left of it once the lists were read again; the very same where all of it is. */
export const stillSo = (
  asked: AskedAgains,
  accounts: readonly Account[]
): AskedAgains => {
  const known = new Map(
    accounts.map((each) => [askedKey(each.service, each.account), each])
  );
  const left = Object.entries(asked).filter(
    ([key, { busy, heard }]) =>
      busy || (heard !== undefined && isStillSo(heard, known.get(key)))
  );
  return left.length === Object.keys(asked).length
    ? asked
    : Object.fromEntries(left);
};
