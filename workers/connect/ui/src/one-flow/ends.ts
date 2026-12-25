// The day an account ends, as its row says it, and what there is to press while it is time to act.
import { endsLine, worksUntil } from "../ends-words.ts";
import type { AccountEnd } from "../ends-words.ts";
import type { Mutable } from "../suites.ts";
import type { Account } from "./service.ts";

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
  // A new sign-in of the last kind ends that day too.
  if (ends.final !== true && account.cannot?.includes("again") !== true) {
    ending.status = { ...status, fix: { does: "sign-in" } };
  }
  return ending;
};
