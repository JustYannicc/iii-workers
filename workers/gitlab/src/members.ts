// Who is in a project, and the changes of it once the person approved exactly this call. A username
// can be given to somebody else, and a role can change meanwhile, so both are read again first, and so
// is what lets somebody removed stay in.
import { given, ServiceRefused } from "connect/service";
import { Effect } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  addMember,
  changeMember,
  levelOf,
  listMembers,
  NotOffered,
  NotWhatWasApproved,
  removeMember,
  roleOf,
  User,
  viewMember,
} from "./contracts.ts";
import type { Member } from "./contracts.ts";
import { heldTo, personOf } from "./held.ts";
import {
  Answered,
  asMember,
  isPerson,
  memberAt,
  membersOf,
  membershipOf,
  outcomeOf,
  OWN_ACCESS,
} from "./memberships.ts";
import type { Named } from "./memberships.ts";
import {
  below,
  change,
  fixedAt,
  get,
  getPage,
  pageOf,
  projectAt,
} from "./requests.ts";
import { API, note, service } from "./service.ts";
import { Entrance, Listed, orNull, throughGroups } from "./through-groups.ts";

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

export const listMembersLive = implement(
  listMembers,
  ({ account, project, search, ...paging }) =>
    Effect.gen(function* list() {
      yield* note({ project });
      const page = yield* pageOf(paging);
      const found = yield* getPage(
        account,
        below(membersOf(project), "/all"),
        Listed,
        { query: search, ...page }
      );
      yield* note({ found: found.items.length });
      return {
        members: found.items.map((listed) => ({
          ...membershipOf(listed),
          role: roleOf(listed.access_level) ?? null,
        })),
        next_page: found.next_page,
      };
    })
);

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

export const addMemberLive = implement(
  addMember,
  ({ expires_at, role, ...call }) =>
    Effect.gen(function* add() {
      yield* requirePersonApproval(addMember);
      const { account, project } = call;
      yield* note({ project, role });
      const { id } = yield* isPerson(call);
      const answer = yield* change({
        account,
        body: given({
          access_level: levelOf(role),
          expires_at: expires_at ?? undefined,
          user_id: id,
        }),
        method: "POST",
        ...membersOf(project),
      }).pipe(service.as(Answered));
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
    Effect.gen(function* update() {
      yield* requirePersonApproval(changeMember);
      const { account, project } = call;
      yield* note({ project, role });
      const before = yield* isMember(call);
      if (before.awaiting === true) {
        return yield* new NotOffered(AWAITING);
      }
      yield* heldTo("member", before.expires_at === expires_at_now);
      const answer = yield* change({
        account,
        // Both, always: GitLab leaves an end date that is not sent as it is.
        body: { access_level: levelOf(role), expires_at },
        method: "PUT",
        ...memberAt(project, before.id),
      }).pipe(service.as(Answered));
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
      yield* change({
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
