import { Button } from "@iii-dev/console-ui";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { failureOf, visit } from "iii-effect-ui";
import { useAtom, useAtomValue } from "iii-effect-ui/react";
import { useState } from "react";

// The saved resets the gateway used by itself (gateway::resets::use-when-empty): one line each, the latest
// few, under the switch that lets it.
import type { resetsUsed } from "../../src/resets-contract.ts";
import { InlineError } from "./bits.tsx";
import type { Announce } from "./focus.ts";
import { fromBefore } from "./old-figures.ts";
import { Said } from "./resets-question.tsx";
import type { Confirm } from "./resets-question.tsx";
import { dayText } from "./resets.ts";
import * as State from "./state.ts";

const MOST_SHOWN = 5;
type Use = (typeof resetsUsed.output.Type)["uses"][number];

const usedText = ({ at, label, left, outcome }: Use) => {
  const start = `${dayText(at)}: the gateway`;
  if (outcome === "reset") {
    return `${start} used a saved reset for ${label}, which had nothing left. ${left} left.`;
  }
  return outcome === "no_answer" || outcome === "already_used"
    ? `${start} sent a saved reset for ${label}, and Claude did not confirm it. If it was used, ${left} left.`
    : `${start} tried a saved reset for ${label}, and Claude did not take it. ${left} left.`;
};

const QUESTION = [
  "Agents can then have the gateway use a saved reset without asking you: only for an account whose week is used up and renews in more than 12 hours, and only while no other Claude account has room or before the reset ends within a day.",
  "At most one for each account in 24 hours. You get a notice each time.",
  "A used reset cannot be taken back.",
];

const Switch = ({
  announce,
  confirm,
  isOn,
  isUnknown,
}: {
  announce: Announce;
  confirm: Confirm;
  isOn: boolean;
  /** How it stands was not read just now: it can be switched off, and not on. */
  isUnknown: boolean;
}) => {
  const [result, allow] = useAtom(State.allowResets, { mode: "promise" });
  const [underway, setUnderway] = useState(false);
  const stops = isOn || isUnknown;
  const press = async () => {
    const sure =
      stops ||
      (await confirm({
        confirmLabel: "Switch it on",
        description: <Said lines={QUESTION} />,
        title: "Let the gateway use saved Claude resets by itself?",
      }));
    if (!sure) {
      return;
    }
    try {
      const answer = await allow(!stops);
      setUnderway(answer.underway === true);
      announce(`Using saved resets by itself is ${stops ? "off" : "on"}.`);
    } catch {
      // The line words the failure itself.
      announce("The switch was not changed.", "assertive");
    }
  };
  return (
    <>
      <Button
        aria-label={
          stops
            ? "Stop using saved Claude resets by itself"
            : "Let the gateway use saved Claude resets by itself"
        }
        disabled={result.waiting}
        onClick={() => {
          void press();
        }}
        size="sm"
        variant="secondary"
      >
        {stops ? "Switch off" : "Switch on"}
      </Button>
      {underway && <p>A reset was already on its way and may still be used.</p>}
      {!result.waiting && failureOf(result) !== undefined && (
        <InlineError message="The gateway did not confirm the switch. Read the page again to see how it stands." />
      )}
    </>
  );
};

export const UsedByGateway = ({
  announce,
  confirm,
}: {
  announce: Announce;
  confirm: Confirm;
}) => {
  const read = useAtomValue(State.resetsByGateway);
  const old = fromBefore(read, useAtomValue(visit));
  const known = Option.getOrUndefined(AsyncResult.value(read));
  const failed = AsyncResult.isFailure(read) && !read.waiting;
  const isUnknown = old || AsyncResult.isFailure(read);
  if (known === undefined) {
    // Off has to be in reach also where nothing could be read.
    return failed ? (
      <div className="gateway-ui-quiet">
        <span>
          Couldn’t read whether the gateway uses saved Claude resets by
          itself.{" "}
        </span>
        <Switch announce={announce} confirm={confirm} isOn={false} isUnknown />
      </div>
    ) : null;
  }
  const onOrOff = known.on ? "on" : "off";
  return (
    <div className="gateway-ui-quiet">
      <span>
        Uses saved Claude resets by itself when everything is used up:{" "}
        {isUnknown ? "not read just now" : onOrOff}{" "}
      </span>
      <Switch
        announce={announce}
        confirm={confirm}
        isOn={known.on}
        isUnknown={isUnknown}
      />
      {known.uses.length > 0 && (
        <ul aria-label="Saved resets the gateway used">
          {known.uses.slice(0, MOST_SHOWN).map((use) => (
            <li key={`${use.at} ${use.label}`}>{usedText(use)}</li>
          ))}
        </ul>
      )}
    </div>
  );
};
