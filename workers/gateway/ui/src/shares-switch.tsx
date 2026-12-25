import { Button } from "@iii-dev/console-ui";
import { failureOf } from "iii-effect-ui";
import { useAtom, useAtomValue } from "iii-effect-ui/react";

// Using a lab's proposed shares, and stopping: the button on its card, the question before it, and
// how it went. It works only on what this visit has just read.
import { InlineError } from "./bits.tsx";
import type { Announce } from "./focus.ts";
import { labName } from "./format.ts";
import { Said } from "./resets-question.tsx";
import type { Confirm } from "./resets-question.tsx";
import {
  failedText,
  SHARED_LABS,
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
}

const useSharesBusy = () => {
  const claude = useAtomValue(State.applyShares("claude"));
  const codex = useAtomValue(State.applyShares("codex"));
  return claude.waiting || codex.waiting;
};

/** The labs whose shares are in use. */
export const labsInUse = ({ applying }: BalanceExplain) =>
  SHARED_LABS.filter((lab) => applying?.providers.includes(lab) ?? false);

export const useSharesSwitch = ({
  controls: { announce, confirm, locked },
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
  const used = labsInUse(explain);
  const inUse = used.includes(lab);
  const name = labName(lab);

  const press = async () => {
    const others = used.filter((each) => each !== lab);
    const { lines, ...question } = inUse
      ? stopQuestionText(lab, others)
      : startQuestionText(lab, vendor, others);
    const sure = await confirm({
      ...question,
      description: <Said lines={lines} />,
    });
    if (!sure) {
      return;
    }
    try {
      await apply({ instance: explain.instance, on: !inUse });
      announce(
        inUse
          ? `${name}: these shares are no longer used.`
          : `${name}: these shares are in use.`
      );
    } catch {
      // The card words the failure itself.
      announce(
        `${name}: that did not go through as asked. The card says why.`,
        "assertive"
      );
    }
  };

  const failure = result.waiting ? undefined : failureOf(result);
  const word = inUse
    ? { press: "Stop using them", wait: "Stopping…" }
    : { press: "Use these shares", wait: "Switching…" };
  // Its mode is off: there are no shares to use, only some to stop using.
  const offered = inUse || (vendor !== undefined && vendor.mode !== "off");
  return {
    button: offered && (
      <Button
        aria-label={
          inUse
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
    inUse,
    said: failure !== undefined && (
      <div className="gateway-ui-balance-note">
        <InlineError message={failedText(failure)} />
      </div>
    ),
  };
};
