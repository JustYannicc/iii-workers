import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useAtomValue } from "iii-effect-ui/react";

// The saved resets the gateway used by itself (gateway::resets::use-when-empty): one line each, the latest
// few. Nothing at all while it never used one.
import type { resetsUsed } from "../../src/resets-contract.ts";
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

export const UsedByGateway = () => {
  const read = useAtomValue(State.resetsByGateway);
  const uses = Option.getOrUndefined(AsyncResult.value(read))?.uses ?? [];
  if (uses.length > 0) {
    return (
      <ul
        aria-label="Saved resets the gateway used"
        className="gateway-ui-quiet"
      >
        {uses.slice(0, MOST_SHOWN).map((use) => (
          <li key={`${use.at} ${use.label}`}>{usedText(use)}</li>
        ))}
      </ul>
    );
  }
  return AsyncResult.isFailure(read) && !read.waiting ? (
    <p className="gateway-ui-quiet">
      Couldn’t read whether the gateway used a saved reset by itself.
    </p>
  ) : null;
};
