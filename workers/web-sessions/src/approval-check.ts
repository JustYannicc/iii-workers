// web-sessions' own check of a write's approval, before anything is sent: the kit builds it from
// person-approval's proof, and this holds it to the same rules on the way in. The function the
// person approved is marked as a spend, send, physical act or deletion for good (the schema allows
// no other); every fact a preview must show is among the arguments they approved; and the terms are
// among them. The function must be one of the site owner's own, so one worker's approval never
// drives another worker's site by a mis-wired call. That a person approved at all is
// person-approval's, in the service worker's handler: this cannot see the decision, only that the
// approval holds together.
import { Effect, Option } from "effect";

import { approvalHolds, factsIn } from "./approval.ts";
import { NotAllowed } from "./contracts.ts";
import type { Intent, Step } from "./contracts.ts";
import { ownerOf } from "./owners.ts";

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
  const { approval } = intent;
  return ownerOf(site).pipe(
    Effect.flatMap((owner) => {
      const named = Option.getOrUndefined(owner);
      // The approval is for one of the site owner's own functions, or for none of this site's.
      return named !== undefined &&
        approval.contract.id.startsWith(`${named}::`)
        ? Effect.void
        : Effect.fail(
            new NotAllowed({
              reason: `the approval is for ${approval.contract.id}, which is not a function of ${named ?? "the site's owner"}; nothing was sent`,
              site,
            })
          );
    }),
    Effect.andThen(
      approvalHolds(
        site,
        approval.contract.on_behalf,
        new Set(factsIn(approval.arguments)),
        { audience: approval.audience, shows: approval.shows, steps }
      )
    )
  );
};
