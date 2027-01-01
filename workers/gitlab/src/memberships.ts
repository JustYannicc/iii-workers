// What every change of who is in a project shares: whose membership it is, what GitLab says it is, and
// whether it became what was asked for.
import { given } from "connect/service";
import { Effect, Schema } from "effect";

import {
  NotWhatWasApproved,
  roleOf,
  UnexpectedAnswer,
  User,
} from "./contracts.ts";
import type { Member } from "./contracts.ts";
import { heldTo, personOf } from "./held.ts";
import { below, projectAt } from "./requests.ts";
import { Listed } from "./through-groups.ts";

export const membersOf = (project: string) =>
  below(projectAt(project), "/members");
export const memberAt = (project: string, user: number) =>
  below(membersOf(project), "/{user}", { user });

/** A membership as this worker names it, but for its role. */
export const membershipOf = ({
  expires_at,
  id,
  member_role,
  membership_state,
  name,
  username,
  web_url,
}: typeof Listed.Type): Omit<Member, "role"> => ({
  expires_at: expires_at ?? null,
  id,
  name,
  username,
  web_url,
  ...given({
    awaiting: membership_state === "awaiting" ? (true as const) : undefined,
    custom_role:
      (member_role ?? null) === null
        ? undefined
        : (member_role?.name ?? "custom"),
  }),
});

/** The same with its role, which has to be one a project has. */
export const asMember = Effect.fnUntraced(function* asMember(
  listed: typeof Listed.Type
) {
  const role = roleOf(listed.access_level);
  if (role === undefined) {
    return yield* new UnexpectedAnswer({
      reason: "GitLab gave a member a role this worker does not know",
      service: "GitLab",
    });
  }
  const member: Member = { ...membershipOf(listed), role };
  return member;
});

export interface Named {
  readonly account?: string | undefined;
  readonly name_now: string;
  readonly project: string;
  readonly user_id: number;
  readonly username: string;
}

/** The username is still the person's who was read: a name given up can be somebody else's. */
export const isPerson = Effect.fnUntraced(function* isPerson({
  account,
  name_now,
  user_id,
  username,
}: Named) {
  const user = yield* personOf(account, username, User);
  if (user === undefined) {
    return yield* new NotWhatWasApproved({ reason: "not_found", what: "user" });
  }
  yield* heldTo("user", user.id === user_id && user.name === name_now);
  return user;
});

export const OWN_ACCESS = {
  capability: "Changing the account's own access to a project",
  reason:
    "an account that takes its own role away cannot give it back to itself.",
  route:
    "a person doing it in GitLab, on the project's page Manage, Members, or another owner there.",
};
/** What GitLab answers with 202 when an administrator has to agree first: `{ message: { ada: "…" } }`. */
const Queued = Schema.Struct({
  message: Schema.Record(Schema.String, Schema.String),
});
export const Answered = Schema.Union([Listed, Queued]);

/** What became of a membership that was asked for, as GitLab's answer has it. */
export const outcomeOf = Effect.fnUntraced(function* outcomeOf(
  answer: typeof Answered.Type,
  asked: Pick<Member, "expires_at" | "role">
) {
  if ("message" in answer) {
    return {
      done: false,
      why_not:
        "Nothing is changed yet: this GitLab wants an administrator to agree first, and has asked for it.",
    };
  }
  const member = yield* asMember(answer);
  if (member.awaiting === true) {
    return {
      done: false,
      member,
      why_not:
        "It waits: GitLab lists them, but lets them in only once an owner of the group agrees or has a seat for them.",
    };
  }
  return member.role === asked.role && member.expires_at === asked.expires_at
    ? { done: true, member }
    : {
        done: false,
        member,
        why_not:
          "GitLab has them with another role or end date than was asked for: member says which.",
      };
});
