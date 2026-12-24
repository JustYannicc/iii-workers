// The members of a meeting space: people given a role in it. Every change reads the meeting and the
// member first, and does nothing when either is not what the person read.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { heldTo, NotWhatWasApproved } from "./asks.ts";
import {
  batchUpdateMembers,
  createMember,
  deleteMember,
  describeBatchUpdateMembers,
  describeCreateMember,
  describeDeleteMember,
  describeUpdateMember,
  getMember,
  listMembers,
  updateMember,
} from "./contracts.ts";
import { GoogleMember, memberOf, spaceOfMember } from "./google.ts";
import { below, getOne, getPage, note, pageOf, paths } from "./request.ts";
import { service } from "./service.ts";
import {
  createMemberLine,
  deleteMemberLine,
  updateMemberLine,
  updateMembersLine,
} from "./space-lines.ts";
import type { MemberChange } from "./space-lines.ts";
import { readMeeting } from "./spaces.ts";
import type { OnMeeting } from "./spaces.ts";
import { describing, takesAll } from "./takes.ts";

const Member = service.as(GoogleMember);

/** Puts the space Google says a member is in on the wide event, never what the call gave. */
const noteSpaceOf = (member: typeof GoogleMember.Type | undefined) => {
  const space = member === undefined ? undefined : spaceOfMember(member);
  return space === undefined ? Effect.void : note({ space });
};

export const listMembersLive = implement(listMembers, (input) =>
  getPage(
    input,
    below(paths.space(input.space_id), "/members"),
    "members",
    GoogleMember
  ).pipe(
    Effect.tap(({ items }) => noteSpaceOf(items[0])),
    Effect.map(({ items, next_page_token }) => ({
      members: items.map(memberOf),
      next_page_token,
    }))
  )
);

export const getMemberLive = implement(
  getMember,
  ({ account, member_id, space_id }) =>
    getOne(account, paths.member(space_id, member_id), GoogleMember).pipe(
      Effect.tap((member) =>
        Effect.andThen(
          note({ member: memberOf(member).id }),
          noteSpaceOf(member)
        )
      ),
      Effect.map(memberOf)
    )
);

/** Fails unless the member is who the person read, in the role they read. */
const isAsRead = Effect.fnUntraced(function* isAsRead(
  { account, space_id }: OnMeeting,
  said: Omit<MemberChange, "role">
) {
  const member = yield* getOne(
    account,
    paths.member(space_id, said.member_id),
    GoogleMember
  ).pipe(Effect.map(memberOf));
  yield* heldTo(
    "other_member",
    member.email?.toLowerCase(),
    said.email_now.toLowerCase()
  );
  // No role is what Google answers for a plain member, so it is compared as it is: once Google
  // names one, or one this worker does not know, nothing is changed.
  if (member.role !== said.role_now) {
    return yield* new NotWhatWasApproved({ reason: "other_role" });
  }
});

export const createMemberLive = implement(createMember, (input) =>
  Effect.gen(function* add() {
    yield* requirePersonApproval(createMember);
    yield* takesAll(createMember, input);
    const { account, email, role, space_id } = input;
    yield* readMeeting(input);
    const member = yield* service
      .send({
        account,
        body: role === undefined ? { email } : { email, role },
        method: "POST",
        ...below(paths.space(space_id), "/members"),
      })
      .pipe(Member, Effect.map(memberOf));
    yield* note({ member: member.id, space: space_id });
    return member;
  })
);

export const updateMemberLive = implement(updateMember, (input) =>
  Effect.gen(function* change() {
    yield* requirePersonApproval(updateMember);
    yield* takesAll(updateMember, input);
    const { account, member_id, role, space_id } = input;
    yield* readMeeting(input);
    yield* note({ member: member_id, space: space_id });
    yield* isAsRead(input, input);
    return yield* service
      .send({
        account,
        body: { role },
        method: "PATCH",
        ...paths.member(space_id, member_id),
        query: { updateMask: "role" },
      })
      .pipe(Member, Effect.map(memberOf));
  })
);

export const batchUpdateMembersLive = implement(batchUpdateMembers, (input) =>
  Effect.gen(function* change() {
    yield* requirePersonApproval(batchUpdateMembers);
    yield* takesAll(batchUpdateMembers, input);
    const { account, members, space_id } = input;
    yield* readMeeting(input);
    yield* note({ count: members.length, space: space_id });
    yield* Effect.forEach(members, (each) => isAsRead(input, each), {
      concurrency: 4,
      discard: true,
    });
    const { items } = yield* service
      .send({
        account,
        body: {
          requests: members.map(({ member_id, role }) => ({
            member: { name: `spaces/${space_id}/members/${member_id}`, role },
          })),
          // Google takes the mask at the top for every request; one only on each is refused.
          updateMask: "role",
        },
        method: "POST",
        ...below(paths.space(space_id), "/members:batchUpdate"),
      })
      .pipe(Effect.flatMap(pageOf("members", GoogleMember)));
    return { members: items.map(memberOf) };
  })
);

export const deleteMemberLive = implement(deleteMember, (input) =>
  Effect.gen(function* remove() {
    yield* requirePersonApproval(deleteMember);
    yield* takesAll(deleteMember, input);
    const { account, member_id, space_id } = input;
    yield* readMeeting(input);
    yield* note({ member: member_id, space: space_id });
    yield* isAsRead(input, input);
    yield* service.send({
      account,
      method: "DELETE",
      ...paths.member(space_id, member_id),
    });
    return { member_id };
  })
);

export const describeMembersLive = [
  describing(describeCreateMember, createMemberLine),
  describing(describeUpdateMember, updateMemberLine),
  describing(describeBatchUpdateMembers, updateMembersLine),
  describing(describeDeleteMember, deleteMemberLine),
] as const;
