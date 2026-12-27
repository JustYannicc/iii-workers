// The line a person would read beside a held aws::script::run (its describe function). The function
// administers (`onBehalf: "administers"`) and refuses every call for now; an earlier version also
// prepared approvals and kept them in iii's state under PREFIX, which the scheduled check drops.
import * as Predicate from "effect/Predicate";
import { idAsShown, quotedText } from "person-approval/line";

import type { Approval } from "./approval-contracts.ts";

/** Where an earlier version kept the approvals it prepared; nothing reads them. */
export const PREFIX = "approval/";

/**
 * The line approval-gate shows a person with a held run (its describe function): where, as whom
 * and in which Region first, so a cut never hides them; then the script itself (AWS's `code`, at
 * most 256 characters, NotShownWhole), the names of any other arguments, and where the output
 * goes.
 */
export const summaryOf = (approval: Approval) => {
  const where = `In AWS account ${idAsShown(approval.account_name)} (${approval.aws_account_id}, ${approval.production ? "marked as PRODUCTION" : "not marked as production"}) as role ${approval.role}, Region ${approval.region}, through the sign-in ${approval.account}`;
  const { code } = approval.arguments;
  const others = Object.keys(approval.arguments).filter(
    (key) => key !== "code"
  );
  const run = Predicate.isString(code)
    ? `run ${quotedText(code)}`
    : "run the script in the arguments shown";
  const also =
    others.length === 0
      ? ""
      : `, with the arguments ${others.map(idAsShown).join(", ")}`;
  return `${where}: ${run}${also}. Its output returns to the caller.`;
};
