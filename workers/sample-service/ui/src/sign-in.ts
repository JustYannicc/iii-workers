// Where a failure sends the person, free of React so a test reads it: connect's sign-in link when
// the account needs one, checked as connect's own page checks it (https, or the machine itself),
// or why it cannot open.
import { whyNotOpen } from "connect/sign-in-link";

import { AccountNotFound, SignInRequired } from "../../src/contracts.ts";

/**
 * The address to open, or why it cannot be, for a failure that needs a person to sign in; `null`
 * for any other failure. `consoleHost` is the host the console is open on.
 */
export const signInOf = (error: Error | undefined, consoleHost: string) => {
  if (!(error instanceof SignInRequired || error instanceof AccountNotFound)) {
    return null;
  }
  return whyNotOpen(error.sign_in_url, consoleHost);
};
