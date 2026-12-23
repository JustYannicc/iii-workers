// The consent a sign-in or a key needs to take the place of one kept here by somebody else. It is
// asked for once what needs it has started, and a press the person gave up gets none.
import type { Give } from "../actions.ts";
import type { SuiteRow } from "../suites.ts";
import { CancelledError, usePresses } from "./press.ts";

export const useConsents = (give: Give) => {
  const { drop, take } = usePresses();
  /** For this press: how to ask, where it takes the place of a key of `replaced`; else nothing. */
  const consentFor = (
    suite: SuiteRow,
    account: string | undefined,
    replaced: string | undefined
  ) => {
    const wanted = take();
    if (replaced === undefined) {
      return;
    }
    return {
      consent: async () => {
        try {
          return await wanted(give.consent(suite, account, replaced));
        } catch (error) {
          if (error instanceof CancelledError) {
            return;
          }
          throw error;
        }
      },
    };
  };
  return { consentFor, drop };
};
