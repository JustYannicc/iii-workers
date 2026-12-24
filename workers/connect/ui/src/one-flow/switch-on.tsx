// Opens the provider's page that switches on what an account's services need, and from then on asks
// connect again until the row no longer needs it: when the person comes back to this page, and every
// few seconds, since a provider can take some minutes to act on it.
import { Button } from "console-blocks/ui/button";
import { useAtomSet } from "iii-effect-ui/react";
import { useEffect, useRef, useState } from "react";

import { checkQuietly } from "../state.ts";
import type { SuiteCheck } from "./check-now.tsx";
import { FIX_WORDS } from "./status.ts";

const EVERY_MS = 20_000;
/** From then on connect's own round finds it, a quarter of an hour later at most. */
const GIVES_UP_MS = 15 * 60_000;

export const SwitchOn = ({
  account,
  called,
  url,
}: {
  /** The account connect is asked about; without one, only the page opens. */
  readonly account: SuiteCheck | undefined;
  readonly called: string;
  readonly url: string;
}) => {
  const ask = useAtomSet(checkQuietly, { mode: "promise" });
  const asking = useRef(false);
  const [openedAt, setOpenedAt] = useState<number>();
  const name = account?.row.account;
  const service = account?.suite.id;
  useEffect(() => {
    if (openedAt === undefined || name === undefined || service === undefined) {
      return;
    }
    const asks = async () => {
      asking.current = true;
      await ask({ account: name, service });
      asking.current = false;
    };
    const again = () => {
      if (!asking.current) {
        void asks();
      }
    };
    const timer = setInterval(() => {
      if (Date.now() - openedAt > GIVES_UP_MS) {
        clearInterval(timer);
        return;
      }
      again();
    }, EVERY_MS);
    window.addEventListener("focus", again);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", again);
    };
  }, [ask, name, openedAt, service]);
  return (
    <Button
      nativeButton={false}
      render={
        <a
          aria-label={`${FIX_WORDS["switch-on"]}: ${called}`}
          href={url}
          onClick={() => {
            setOpenedAt(Date.now());
          }}
          rel="noopener noreferrer"
          target="_blank"
        >
          {FIX_WORDS["switch-on"]}
        </a>
      }
      size="sm"
      variant="outline"
    />
  );
};
