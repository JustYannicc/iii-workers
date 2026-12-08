// What the page can say after the proxy reports a sign-in done: that the account is listed only
// when the re-read list shows one the page had not seen before the sign-in started.
import { labName } from "./format.ts";
import type { Account, SignInProvider } from "./types.ts";

export const NOT_LISTED_YET =
  "Signed in. The proxy may take a moment to list it.";

/**
 * `before`: the indexes of every account listed when the sign-in started (null: the list was not
 * read yet). A sign-in to a provider adds an account of the same kind.
 */
export const signedInDetail = (
  provider: SignInProvider,
  before: ReadonlySet<string> | null,
  accounts: readonly Account[]
): string => {
  if (before === null) {
    return NOT_LISTED_YET;
  }
  const fresh = accounts.some(
    (account) => account.kind === provider && !before.has(account.index)
  );
  return fresh
    ? `The account is in ${labName(provider)}'s list above.`
    : NOT_LISTED_YET;
};
