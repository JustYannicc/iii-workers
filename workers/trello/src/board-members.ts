// Who is on a board: read, invited and taken off, both changes once the person approved it and the
// board is the one they read about.
import { Effect, Option, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { asAccount, heldTo, isBoard, quoted } from "./approved.ts";
import {
  By,
  describeInvite,
  describeRemoveBoardMember,
  invite,
  listBoardMembers,
  removeBoardMember,
} from "./contracts.ts";
import { AlreadyOnBoard, NotAsAsked } from "./failures.ts";
import { note, requireScope, service } from "./service.ts";

const Membership = Schema.Struct({
  member: By,
  memberType: Schema.String,
  unconfirmed: Schema.optionalKey(Schema.Boolean),
});

/** Who is on a board, and as what. */
const membersOf = (account: string | undefined, board: string) =>
  service
    .send({
      account,
      method: "GET",
      params: { board },
      path: "/1/boards/{board}/memberships",
      query: { member: true, member_fields: "fullName,username" },
    })
    .pipe(service.as(Schema.Array(Membership)));

/** The member a username names. Trello also answers an id there, whose username is another. */
const memberCalled = Effect.fnUntraced(function* memberCalled(
  account: string | undefined,
  username: string
) {
  const found = yield* service
    .send({
      account,
      method: "GET",
      params: { member: username },
      path: "/1/members/{member}",
      query: { fields: "username" },
    })
    .pipe(
      service.as(Schema.Struct({ id: Schema.String, username: Schema.String }))
    );
  yield* heldTo(
    "member",
    username,
    found.username.toLowerCase() === username.toLowerCase()
  );
  return found.id;
});

export const inviteLive = implement(
  invite,
  ({ account, board_id, board_name, email, role = "normal", username }) =>
    Effect.gen(function* inviting() {
      yield* requirePersonApproval(invite);
      yield* note({ board_id, role });
      yield* requireScope(account, "write:board:membership:trello");
      yield* isBoard({ account, id: board_id, name: board_name });
      const before = yield* membersOf(account, board_id);
      const roles = new Map(
        before.map(({ member, memberType }) => [member.id, memberType])
      );
      if (username === undefined) {
        yield* service.send({
          account,
          body: { email, type: role },
          method: "PUT",
          params: { board: board_id },
          path: "/1/boards/{board}/members",
        });
      } else {
        const id = yield* memberCalled(account, username);
        const already = roles.get(id);
        if (already !== undefined) {
          return yield* new AlreadyOnBoard({ board_id, role: already });
        }
        // Without allowBillableGuest Trello refuses to make them a guest the Workspace pays for.
        yield* service.send({
          account,
          body: { type: role },
          method: "PUT",
          params: { board: board_id, member: id },
          path: "/1/boards/{board}/members/{member}",
        });
      }
      // The invitation is out, whatever becomes of looking: a failure here would have it sent again.
      const after = yield* membersOf(account, board_id).pipe(
        Effect.tapError(({ _tag }) => note({ looking_after: _tag })),
        Effect.option
      );
      if (Option.isNone(after)) {
        return { board_id, listed: null, role, sent: true };
      }
      const added = after.value.filter(({ member }) => !roles.has(member.id));
      if (added.some(({ memberType }) => memberType !== role)) {
        return yield* new NotAsAsked({
          fields: ["role"],
          id: board_id,
          made: false,
          what: "board",
        });
      }
      return { board_id, listed: added.length > 0, role, sent: true };
    })
);

export const removeBoardMemberLive = implement(
  removeBoardMember,
  ({ account, board_id, board_name, username }) =>
    Effect.gen(function* removing() {
      yield* requirePersonApproval(removeBoardMember);
      yield* note({ board_id });
      yield* requireScope(account, "write:board:membership:trello");
      yield* isBoard({ account, id: board_id, name: board_name });
      const member = yield* memberCalled(account, username);
      yield* service.send({
        account,
        method: "DELETE",
        params: { board: board_id, member },
        path: "/1/boards/{board}/members/{member}",
      });
      return { board_id, username };
    })
);

export const listBoardMembersLive = implement(
  listBoardMembers,
  ({ account, board_id }) =>
    note({ board_id }).pipe(
      Effect.andThen(membersOf(account, board_id)),
      Effect.tap((members) => note({ members: members.length })),
      Effect.map((memberships) => ({
        members: memberships.map(({ member, memberType, unconfirmed }) => ({
          ...member,
          memberType,
          unconfirmed: unconfirmed ?? false,
        })),
      }))
    )
);

const AS = {
  admin: "an admin, who can change everything and everyone on it",
  normal: "a normal member",
  observer: "an observer",
} as const;

export const describeInviteLive = implementDescription(
  describeInvite,
  ({
    account,
    board_id,
    board_name,
    email,
    role = "normal",
    username = "",
  }: typeof invite.input.Type) =>
    `Invite ${email ?? `the Trello member ${username}`} to the Trello board ${quoted(board_name)} (${board_id}), as ${asAccount(account)}, as ${AS[role]}; they are told and see the whole board${email === undefined ? "" : ". If they are on it already, this changes what they may do there; if they are a guest on another board of its Workspace, Trello may charge the Workspace for them"}`
);

export const describeRemoveBoardMemberLive = implementDescription(
  describeRemoveBoardMember,
  ({
    account,
    board_id,
    board_name,
    username,
  }: typeof removeBoardMember.input.Type) =>
    `Take the Trello member ${username} off the Trello board ${quoted(board_name)} (${board_id}), as ${asAccount(account)}`
);

export const boardMembersLive = [
  inviteLive,
  removeBoardMemberLive,
  listBoardMembersLive,
  describeInviteLive,
  describeRemoveBoardMemberLive,
] as const;
