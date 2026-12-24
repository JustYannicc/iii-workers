// Once the provider's page that switches APIs on was opened, asks connect again about every account
// of the suite that lacks some, since they share the app's project: when the person comes back to
// this page, and every few seconds, as a provider can take some minutes to act on it. It draws
// nothing, and stands with the service's row: an account's own line goes on without its button as
// soon as that one works, while the others may still wait.
import { useAtomSet } from "iii-effect-ui/react";
import { useEffect, useEffectEvent } from "react";

import { useOneSend } from "../one-send.ts";
import { checkQuietly } from "../state.ts";
import type { SuiteRow } from "../suites.ts";

const EVERY_MS = 20_000;
/** From then on connect's own round finds it, a quarter of an hour later at most. */
const GIVES_UP_MS = 15 * 60_000;

/** No account's name holds one. */
const BETWEEN = "\n";

export const SwitchWatch = ({
  openedAt,
  suite,
}: {
  /** When the page was opened; undefined while nobody did. */
  readonly openedAt: number | undefined;
  readonly suite: SuiteRow;
}): null => {
  const ask = useAtomSet(checkQuietly, { mode: "promise" });
  const { inFlight, send } = useOneSend();
  const { id: service } = suite;
  const lacking = suite.accounts
    .filter(({ apisOff }) => apisOff !== undefined)
    .map(({ account }) => account)
    .join(BETWEEN);
  const again = useEffectEvent(() => {
    if (
      openedAt !== undefined &&
      !inFlight() &&
      Date.now() - openedAt <= GIVES_UP_MS
    ) {
      void send(async () => {
        await ask({ accounts: lacking.split(BETWEEN), service });
      });
    }
  });
  const waits = openedAt !== undefined && lacking !== "";
  // Only by whether anything is waited for: a row drawn again does not begin the wait anew.
  useEffect(() => {
    if (!waits) {
      return;
    }
    const asks = () => {
      again();
    };
    const timer = setInterval(asks, EVERY_MS);
    window.addEventListener("focus", asks);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", asks);
    };
  }, [waits]);
  return null;
};
