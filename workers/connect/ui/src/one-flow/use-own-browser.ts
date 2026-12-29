// The calls behind the two steps of a brought sign-in, for a service's dialog. An answer is told to
// the dialog with the press it is to; one nobody waits for any more is ended at connect like a no.
import { useAtomSet } from "iii-effect-ui/react";
import { useLayoutEffect, useRef, useState } from "react";

import { handOver, sayNo, sayYes } from "../own-sign-in.ts";
import type { OwnAt } from "../own-sign-in.ts";
import type { Flow, Happened, Step } from "./flow.ts";

/** What is said where the yes connected nothing, or nobody knows whether it did. */
const NOT_CONNECTED = {
  over: "That took too long, or the account changed meanwhile. Nothing was connected; hand it over again.",
  unknown:
    "iii couldn't find out whether it's connected. Look at the account's row before you try again.",
} as const;

/** What a dialog does with a sign-in from the person's own browser. */
export interface Brought {
  /** What handing over another account's sign-in does, read before the press; none where nothing. */
  readonly another?: string | undefined;
  /** The person's yes is on its way. */
  readonly busy: boolean;
  readonly confirm: () => void;
  readonly give: (text: string) => void;
  /** The dialog goes away: nothing is waited for, and a question left open is a no. */
  readonly leave: () => void;
  /** A no is no error: the person can hand over another one. */
  readonly refuse: () => void;
}

export const useOwnBrowser = (
  flow: Flow | undefined,
  at: OwnAt,
  onHappen: (happened: Happened) => void
): Brought => {
  const hand = useAtomSet(handOver, { mode: "promise" });
  const yes = useAtomSet(sayYes, { mode: "promise" });
  const no = useAtomSet(sayNo);
  /** The press whose answer is waited for. */
  const press = useRef<string>(undefined);
  const [busy, setBusy] = useState(false);
  /**
   * The dialog as it is when an answer comes: the one it was asked from knows nothing of the press,
   * and would take the answer for one nobody waits for.
   */
  const tell = useRef(onHappen);
  useLayoutEffect(() => {
    tell.current = onHappen;
  });
  const { service } = at;
  const step: Step | undefined = flow?.step;
  const asked = step?.at === "whose" ? step : undefined;

  /** Nothing here is waited for any more: a sign-in that asks whose it is gets its no. */
  const leave = () => {
    press.current = undefined;
    if (asked !== undefined && !busy) {
      no({ account: asked.account, service, signIn: asked.signIn });
    }
  };
  const give = async (text: string) => {
    const of = crypto.randomUUID();
    press.current = of;
    onHappen({ trying: of, type: "bring" });
    const answer = await hand({ ...at, text: { value: text } });
    if (press.current !== of) {
      if ("whose" in answer) {
        const { account, signIn } = answer.whose;
        no({ account, service, signIn });
      }
      return;
    }
    press.current = undefined;
    tell.current(
      "whose" in answer
        ? { of, type: "brought", whose: answer.whose }
        : { of, said: answer.said, type: "not-brought" }
    );
  };
  const confirm = async () => {
    if (asked === undefined || busy) {
      return;
    }
    const { account, signIn } = asked;
    setBusy(true);
    const end = await yes({ account, at, service, signIn });
    setBusy(false);
    tell.current(
      end === "connected"
        ? { account, signIn, type: "connected" }
        : { of: signIn, said: NOT_CONNECTED[end], type: "not-brought" }
    );
  };
  return {
    busy,
    confirm: () => {
      void confirm();
    },
    give: (text) => {
      void give(text);
    },
    leave,
    refuse: () => {
      leave();
      onHappen({ type: "bring" });
    },
  };
};
