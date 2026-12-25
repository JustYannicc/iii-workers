// Who is in a project, and the changes of it once the person approved exactly this call. A username
// can be given to somebody else, and a role can change meanwhile, so both are read again first, and so
// is what lets somebody removed stay in.
import { given, ServiceRefused } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  addMember,
  changeMember,
  levelOf,
  NotOffered,
  NotWhatWasApproved,
  removeMember,
  roleOf,
  UnexpectedAnswer,
  User,
  viewMember,
} from "./contracts.ts";
import type { Member } from "./contracts.ts";
import { heldTo, personOf } from "./held.ts";
import { below, fixedAt, get, projectAt } from "./requests.ts";
import { API, note, service } from "./service.ts";
import { Entrance, Listed, orNull, throughGroups } from "./through-groups.ts";

const membersOf = (project: string) => below(projectAt(project), "/members");
const memberAt = (project: string, user: number) =>
  below(membersOf(project), "/{user}", { user });

/** A membership as this worker names it. */
const asMember = Effect.fnUntraced(function* asMember({
  access_level,
  expires_at,
  id,
  member_role,
  membership_state,
  name,
  username,
  web_url,
}: typeof Listed.Type) {
  const role = roleOf(access_level);
  if (role === undefined) {
    return yield* new UnexpectedAnswer({
      reason: "GitLab gave a member a role this worker does not know",
      service: "GitLab",
    });
  }
  const member: Member = {
    expires_at: expires_at ?? null,
    id,
    name,
    role,
    username,
    web_url,
    ...given({
      awaiting: membership_state === "awaiting" ? (true as const) : undefined,
      custom_role:
        (member_role ?? null) === null
          ? undefined
          : (member_role?.name ?? "custom"),
    }),
  };
  return member;
});

export const viewMemberLive = implement(
  viewMember,
  ({ account, project, username }) =>
    Effect.gen(function* view() {
      yield* note({ project });
      const there = yield* get(account, projectAt(project), Entrance);
      const user = yield* personOf(account, username, User);
      if (user === undefined) {
        return yield* new ServiceRefused({
          reason: "This GitLab has nobody by that username.",
          service: "GitLab",
          status: 404,
        });
      }
      const [listed, through_groups] = yield* Effect.all([
        orNull(account, memberAt(project, user.id), Listed),
        throughGroups(account, project, there, user.id),
      ]);
      const member = listed === null ? null : yield* asMember(listed);
      return {
        member,
        through_groups,
        user,
        visibility: there.visibility,
      };
    })
);

interface Named {
  readonly account?: string | undefined;
  readonly name_now: string;
  readonly project: string;
  readonly user_id: number;
  readonly username: string;
}

/** The username is still the person's who was read: a name given up can be somebody else's. */
const isPerson = Effect.fnUntraced(function* isPerson({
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

const OWN_ACCESS = {
  capability: "Changing the account's own access to a project",
  reason:
    "an account that takes its own role away cannot give it back to itself.",
  route:
    "a person doing it in GitLab, on the project's page Manage, Members, or another owner there.",
};
const CUSTOM_ROLE = {
  capability: "Changing somebody with a role of this GitLab's own",
  reason:
    "what such a role lets them do is this GitLab's to say, so no line could tell it, and it could not be given back here.",
  route: "a person doing it in GitLab, on the project's page Manage, Members.",
};

const AWAITING = {
  capability: "Changing somebody GitLab does not let in yet",
  reason:
    "an owner of the group has to agree first, or a seat is missing, so the new role would do nothing yet.",
  route: "an owner letting them in, in GitLab, on the group's page of members.",
};

/** Their own membership in the project, in the role that was read, and not the account's own. */
const isMember = Effect.fnUntraced(function* isMember(
  call: Named & { readonly role_now: Member["role"] }
) {
  const { account, project, role_now } = call;
  const user = yield* isPerson(call);
  const self = yield* get(account, fixedAt(`${API}/user`), User);
  if (self.id === user.id) {
    return yield* new NotOffered(OWN_ACCESS);
  }
  const listed = yield* orNull(account, memberAt(project, user.id), Listed);
  if (listed === null) {
    return yield* new NotWhatWasApproved({
      reason: "not_found",
      what: "member",
    });
  }
  const before = yield* asMember(listed);
  if (before.custom_role !== undefined) {
    return yield* new NotOffered(CUSTOM_ROLE);
  }
  yield* heldTo("member", before.role === role_now);
  return before;
});

/** What GitLab answers with 202 when an administrator has to agree first: `{ message: { ada: "…" } }`. */
const Queued = Schema.Struct({
  message: Schema.Record(Schema.String, Schema.String),
});
const Answered = Schema.Union([Listed, Queued]);

/** What became of a membership that was asked for, as GitLab's answer has it. */
const outcomeOf = Effect.fnUntraced(function* outcomeOf(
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
          "GitLab took it, and answers with another role or end date than was asked for: member says which.",
      };
});

export const addMemberLive = implement(
  addMember,
  ({ expires_at, role, ...call }) =>
    Effect.gen(function* add() {
      yield* requirePersonApproval(addMember);
      const { account, project } = call;
      yield* note({ project, role });
      const { id } = yield* isPerson(call);
      const answer = yield* service
        .send({
          account,
          body: given({
            access_level: levelOf(role),
            expires_at: expires_at ?? undefined,
            user_id: id,
          }),
          method: "POST",
          ...membersOf(project),
        })
        .pipe(service.as(Answered));
      const { done, ...outcome } = yield* outcomeOf(answer, {
        expires_at,
        role,
      });
      return { added: done, ...outcome };
    })
);

export const changeMemberLive = implement(
  changeMember,
  ({ expires_at, expires_at_now, role, ...call }) =>
    Effect.gen(function* change() {
      yield* requirePersonApproval(changeMember);
      const { account, project } = call;
      yield* note({ project, role });
      const before = yield* isMember(call);
      if (before.awaiting === true) {
        return yield* new NotOffered(AWAITING);
      }
      yield* heldTo("member", before.expires_at === expires_at_now);
      const answer = yield* service
        .send({
          account,
          // Both, always: GitLab leaves an end date that is not sent as it is.
          body: { access_level: levelOf(role), expires_at },
          method: "PUT",
          ...memberAt(project, before.id),
        })
        .pipe(service.as(Answered));
      const { done, ...outcome } = yield* outcomeOf(answer, {
        expires_at,
        role,
      });
      return { before, changed: done, ...outcome };
    })
);

export const removeMemberLive = implement(
  removeMember,
  ({ awaiting = false, through_groups, visibility, ...call }) =>
    Effect.gen(function* remove() {
      yield* requirePersonApproval(removeMember);
      const { account, project } = call;
      yield* note({ project });
      const before = yield* isMember(call);
      yield* heldTo("member", (before.awaiting === true) === awaiting);
      const there = yield* get(account, projectAt(project), Entrance);
      yield* heldTo(
        "project",
        there.visibility === visibility,
        "other_audience"
      );
      const through = yield* throughGroups(account, project, there, before.id);
      yield* heldTo("member", through === through_groups, "other_access");
      yield* service.send({
        account,
        method: "DELETE",
        ...memberAt(project, before.id),
      });
      // They are out by now, whatever this look comes to. Whom a group invited to an invited one lets in
      // GitLab does not list here, so not being listed settles it only where no group was left open.
      const listed = yield* orNull(
        account,
        below(membersOf(project), "/all/{user}", { user: before.id }),
        Listed
      ).pipe(Effect.option);
      const isListed = listed._tag === "Some" && listed.value !== null;
      const isOut =
        listed._tag === "Some" && listed.value === null && through === "none";
      return {
        before,
        removed: true,
        ...given({ still_in: isListed || (isOut ? false : undefined) }),
      };
    })
);
