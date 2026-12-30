// The day an account ends, as its row says it, and what there is to press while it is time to act.
import { cureOf, endsLine, worksUntil } from "../ends-words.ts";
import type { AccountEnd } from "../ends-words.ts";
import type { Mutable } from "../suites.ts";
import type { Account } from "./service.ts";

/**
 * Whether a new sign-in is the thing to press: one of the last kind ends that day too, and what else its
 * row has to press comes first, such as the app's client secret, without which no sign-in works.
 */
const signsInAnew = (
  { cannot, status }: Account,
  { final }: AccountEnd
): boolean =>
  final !== true &&
  status.fix === undefined &&
  cannot?.includes("again") !== true;

/** An end the person can do away with, whatever else its row says: the page for it, then the sign-in. */
const withCure = (
  account: Account,
  ends: AccountEnd,
  service: string
): Account => {
  const cured: Mutable<Account> = {
    ...account,
    ends: endsLine(ends, service),
  };
  const cure = cureOf(ends, service);
  if (cure !== undefined) {
    cured.cure = cure;
  }
  if (account.status.state === "connected" && signsInAnew(account, ends)) {
    cured.status = { ...account.status, fix: { does: "sign-in" } };
  }
  return cured;
};

/**
 * An account with its end. One that ends soon says that, not when it was last checked; one whose APIs
 * are switched off is signed in too, so it says both.
 */
export const withEnd = (
  account: Account,
  ends: AccountEnd | undefined,
  service: string
): Account => {
  if (ends === undefined) {
    return account;
  }
  if (ends.for_good !== undefined) {
    return withCure(account, ends, service);
  }
  if (account.status.apis === true && ends.soon) {
    return { ...account, ends: endsLine(ends, service) };
  }
  if (account.status.state !== "connected") {
    return account;
  }
  if (!ends.soon) {
    const until = worksUntil(ends);
    return until === undefined ? account : { ...account, ends: until };
  }
  const { workedAt: _workedAt, ...status } = account.status;
  const ending: Mutable<Account> = {
    ...account,
    ends: endsLine(ends, service),
    status,
  };
  if (signsInAnew(account, ends)) {
    ending.status = { ...status, fix: { does: "sign-in" } };
  }
  return ending;
};
