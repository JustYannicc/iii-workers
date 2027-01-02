// What a person does in Jira Service Management that no route can do for an agent. Each has a
// function anyway, so an agent that reaches for it learns why it cannot be done and what to do
// instead, rather than finding nothing; it always fails with NotPossible.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { NeedsPersonApproval } from "person-approval/contract";

import { account, Failure, site } from "./shared.ts";

/** Something no route can do for an agent; the function stands so an agent sees why. */
export class NotPossible extends Schema.TaggedError<NotPossible>()(
  "NotPossible",
  { capability: Schema.String, reason: Schema.String }
) {
  override get message() {
    return `${this.capability} cannot be done from here: ${this.reason}`;
  }
}

/** Why each of these cannot be done, by function id, for its handler. */
export const IMPOSSIBLE = new Map<
  string,
  { readonly capability: string; readonly reason: string }
>();

const impossible = (spec: {
  readonly id: string;
  readonly does: string;
  readonly capability: string;
  readonly reason: string;
}) => {
  IMPOSSIBLE.set(spec.id, { capability: spec.capability, reason: spec.reason });
  return {
    description: `${spec.does} This cannot be done for the person, so it always fails with NotPossible: ${spec.reason}`,
    // The one line of everything that always refuses: nobody has anything to approve there.
    approvalDescribe: "jira-service-management::refused::describe",
    error: Schema.Union([Failure, NotPossible, NeedsPersonApproval]),
    id: spec.id,
    // It would be somebody else's login: no approval of one call bounds that.
    onBehalf: "administers" as const,
    refuses:
      "only the customer sets their password, by a mail Atlassian sends them",
  };
};

export const setPortalPassword = defineFunction({
  title: "Set a customer's password (not offered)",
  ...impossible({
    capability: "Setting a customer's portal password",
    does: "Sets or resets a customer's password for the help center portal, or signs them up.",
    id: "jira-service-management::portal-password::set",
    reason:
      "only the customer sets their password, by a link Atlassian sends to their own mailbox; no API sets it, and acting as an agent in the browser cannot either. Invite them with jira-service-management::api::invite-customer, which mails them that link.",
  }),
  input: Schema.Struct({
    account,
    customer: Schema.String.annotate({
      description: "The customer's account id or email address.",
    }),
    site,
  }),
  output: Schema.Struct({ done: Schema.Boolean }),
});
