import { Button } from "@iii-dev/console-ui";
import { failureOf } from "iii-effect-ui";
import { confirmPrivate, useAtom, useAtomValue } from "iii-effect-ui/react";
import { useState } from "react";

// Using a lab's proposed shares, and stopping: the button on its card, the question before it, and
// how it went. It works only on what this visit has just read.
import { InlineError } from "./bits.tsx";
import type { Announce } from "./focus.ts";
import { labName } from "./format.ts";
import { Said } from "./resets-question.tsx";
import type { Confirm } from "./resets-question.tsx";
import {
  failedText,
  isModeOff,
  labsSwitchedOn,
  startQuestionText,
  stopQuestionText,
} from "./shares-words.ts";
import type { SharedLab } from "./shares-words.ts";
import * as State from "./state.ts";
import type { BalanceExplain, BalanceVendor } from "./types.ts";

export interface SharesControls {
  readonly announce: Announce;
  readonly confirm: Confirm;
  /** What is in use was not read in this visit, or is being read again. */
  readonly locked: boolean;
  /** What is in use could not be read the last time. */
  readonly unread: boolean;
}

const useSharesBusy = () => {
  const claude = useAtomValue(State.applyShares("claude"));
  const codex = useAtomValue(State.applyShares("codex"));
  return claude.waiting || codex.waiting;
};

export const useSharesSwitch = ({
  controls: { announce, confirm, locked, unread },
  explain,
  lab,
  vendor,
}: {
  controls: SharesControls;
  explain: BalanceExplain;
  lab: SharedLab;
  vendor: BalanceVendor | undefined;
}) => {
  const [result, apply] = useAtom(State.applyShares(lab), { mode: "promise" });
  const busy = useSharesBusy();
  const [asked, setAsked] = useState(false);
  const inUse = labsSwitchedOn(explain);
  const isOn = inUse.includes(lab);
  const name = labName(lab);

  const press = async () => {
    const sure = await confirmPrivate(confirm, (live) => {
      const { lines, ...question } = isOn
        ? stopQuestionText(lab, explain)
        : startQuestionText(lab, explain, live);
      return { ...question, description: <Said lines={lines} /> };
    });
    if (!sure) {
      return;
    }
    setAsked(!isOn);
    try {
      await apply({ inUse, instance: explain.instance, on: !isOn });
      announce(
        isOn
          ? `${name}: these shares are no longer used.`
          : `${name}: these shares are in use.`
      );
    } catch {
      // The card words the failure itself.
      announce(`${name}: that did not go through as asked.`, "assertive");
    }
  };

  const failure = result.waiting ? undefined : failureOf(result);
  const word = isOn
    ? { press: "Stop using them", wait: "Stopping…" }
    : { press: "Use these shares", wait: "Switching…" };
  // With its mode off there are no shares to use, only some to stop using.
  const offered = isOn || (vendor !== undefined && !isModeOff(vendor));
  return {
    button: offered && (
      <Button
        aria-label={
          isOn
            ? `Stop using the shares for ${name}`
            : `Use these shares for ${name}`
        }
        disabled={locked || busy}
        onClick={() => {
          void press();
        }}
        size="sm"
        variant="secondary"
      >
        {result.waiting ? word.wait : word.press}
      </Button>
    ),
    isOn,
    said: failure !== undefined && (
      <div className="gateway-ui-balance-note">
        <InlineError
          message={failedText(failure, {
            lab,
            now: unread ? undefined : explain,
            on: asked,
          })}
        />
      </div>
    ),
  };
};

/** What was left alone at the last stop, until the person has read it. */
export const NotesRead = ({
  controls: { announce, locked },
  explain: { instance },
}: {
  controls: SharesControls;
  explain: BalanceExplain;
}) => {
  // Stopping when nothing is in use only clears what the gateway noted.
  const [, apply] = useAtom(State.applyShares("claude"), { mode: "promise" });
  const busy = useSharesBusy();
  const clear = async () => {
    try {
      await apply({ inUse: [], instance, on: false });
      announce("Notes cleared.");
    } catch {
      announce("The notes could not be cleared.", "assertive");
    }
  };
  return (
    <Button
      disabled={locked || busy}
      onClick={() => {
        void clear();
      }}
      size="sm"
      variant="secondary"
    >
      Clear notes
    </Button>
  );
};
