// What a person does in Confluence that no route can do for an agent. Each has a function anyway,
// so an agent that reaches for it learns why it cannot be done and what to do instead, rather
// than finding nothing; it always fails with NotPossible.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { NeedsPersonApproval } from "person-approval/contract";

import { account, Failure } from "./shared.ts";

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
  readonly refuses: string;
}) => {
  IMPOSSIBLE.set(spec.id, { capability: spec.capability, reason: spec.reason });
  return {
    // The one line of everything that always refuses: nobody has anything to approve there.
    approvalDescribe: "confluence::refused::describe",
    description: `${spec.does} This cannot be done for the person, so it always fails with NotPossible: ${spec.reason}`,
    error: Schema.Union([Failure, NotPossible, NeedsPersonApproval]),
    id: spec.id,
    onBehalf: "administers" as const,
    refuses: spec.refuses,
  };
};

export const updateAccountSecurity = defineFunction({
  title: "Change account security (not offered)",
  ...impossible({
    capability: "Changing the Atlassian account's security",
    does: "Changes the person's Atlassian password, turns two-step verification on or off, or creates or revokes an API token.",
    id: "confluence::account-security::update",
    reason:
      "Atlassian asks for the person's own password or second factor at each change, which no worker holds and an agent should not. The person does it on their Atlassian account's security page.",
    refuses: "Atlassian asks for the person's own password or second factor",
  }),
  input: Schema.Struct({
    account,
    change: Schema.Literals([
      "password",
      "two-step-verification",
      "api-token",
    ]).annotate({ description: "What the person wants to change." }),
  }),
  output: Schema.Struct({ done: Schema.Boolean }),
});
