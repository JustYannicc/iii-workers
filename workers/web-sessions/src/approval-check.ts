// The kit checks the person's proof in the service worker. Here the runner can only check
// that the approval holds together and that the registered owner and button words agree.
import { Effect, Option } from "effect";

import { approvalHolds } from "./approval.ts";
import { NotAllowed } from "./contracts.ts";
import type { Intent, Site, Step } from "./contracts.ts";
import { ownerOf } from "./owners.ts";

/** NotAllowed unless an approved write's approval holds what one must; nothing for any other run. */
export const checkApproval = (
  registered: Site,
  intent: Intent,
  steps: readonly Step[],
  account: string | undefined
) => {
  if (intent === "read" || intent.approval === undefined) {
    return Effect.void;
  }
  const site = registered.id;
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
      approvalHolds(site, approval, steps, intent.write, registered.acts).pipe(
        Effect.flatMap((checked) =>
          checked.act_digest === approval.act_digest
            ? Effect.void
            : Effect.fail(
                new NotAllowed({
                  site,
                  reason:
                    "the act differs from the approved write or the site's button words changed",
                })
              )
        )
      )
    )
  );
};
