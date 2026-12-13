// web-sessions' own check of a write's approval, before anything is sent: the kit builds it from
// person-approval's proof, and this holds it to the same rules on the way in. The function the
// person approved is marked as a spend, send or physical act (the schema allows no other); every
// fact a preview must show is among the arguments they approved; and the terms are among them.
// That a person approved at all, and that the function is the calling worker's own, is
// person-approval's and the kit's, in the service worker's handler: this cannot see the decision,
// only that the approval it was given holds together.
import { Effect } from "effect";

import { approvalHolds, factsIn } from "./approval.ts";
import { NotAllowed } from "./contracts.ts";
import type { Intent, Step } from "./contracts.ts";

/** NotAllowed unless an approved write's approval holds what one must; nothing for any other run. */
export const checkApproval = (
  site: string,
  intent: Intent,
  steps: readonly Step[],
  account: string | undefined
) => {
  if (intent === "read" || intent.approval === undefined) {
    return Effect.void;
  }
  // A run that names its account names the approval's, or nothing is looked up.
  if (account !== undefined && account !== intent.approval.account) {
    return Effect.fail(
      new NotAllowed({
        reason:
          "the approval is for another account than this run's; nothing was sent",
        site,
      })
    );
  }
  return approvalHolds(
    site,
    intent.approval.contract.on_behalf,
    new Set(factsIn(intent.approval.arguments)),
    {
      audience: intent.approval.audience,
      shows: intent.approval.shows,
      steps,
    }
  );
};
