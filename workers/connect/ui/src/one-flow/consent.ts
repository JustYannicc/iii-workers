// The consent a sign-in or a key needs to take the place of one kept here by somebody else. It is
// asked for once what needs it has started. A press the person gave up gets none, and gets that at
// once: whatever waits for it, such as an open tab or the next press, does not wait for connect.
import { useRef } from "react";

import type { Give } from "../actions.ts";
import type { SuiteRow } from "../suites.ts";

export const useConsents = (give: Give) => {
  const giveUp = useRef<() => void>(undefined);
  const drop = () => {
    giveUp.current?.();
    giveUp.current = undefined;
  };
  /** For this press: how to ask, where it takes the place of a key of `replaced`; else nothing. */
  const consentFor = (
    suite: SuiteRow,
    account: string | undefined,
    replaced: string | undefined
  ) => {
    drop();
    if (replaced === undefined) {
      return;
    }
    const given = Promise.withResolvers<undefined>();
    let isWanted = true;
    giveUp.current = () => {
      isWanted = false;
      given.resolve(undefined);
    };
    return {
      consent: async () =>
        await Promise.race([
          given.promise,
          give.consent(suite, account, replaced, () => isWanted),
        ]),
    };
  };
  return { consentFor, drop };
};
