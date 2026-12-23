// Who is on a board: read, invited and taken off, both changes once the person approved it and the
// board is the one they read about.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { asAccount, isBoard, quoted } from "./approved.ts";
import {
  By,
  describeInvite,
  describeRemoveBoardMember,
  invite,
  listBoardMembers,
  removeBoardMember,
} from "./contracts.ts";
import { note, service } from "./service.ts";

/** The Trello id behind a username, which adding someone to a board takes. */
const memberCalled = (account: string | undefined, username: string) =>
  service
    .send({
      account,
      method: "GET",
      params: { member: username },
      path: "/1/members/{member}",
      query: { fields: "username" },
    })
    .pipe(service.as(Schema.Struct({ id: Schema.String })));

export const inviteLive = implement(
  invite,
  ({ account, board_id, board_name, email, role = "normal", username }) =>
    Effect.gen(function* inviting() {
      yield* requirePersonApproval(invite);
      yield* note({ board_id, role });
      yield* isBoard({ account, id: board_id, name: board_name });
      if (username === undefined) {
        yield* service.send({
          account,
          body: { email, type: role },
          method: "PUT",
          params: { board: board_id },
          path: "/1/boards/{board}/members",
        });
      } else {
        const { id } = yield* memberCalled(account, username);
        // Trello refuses, and charges nobody, when this would make them a paid guest.
        yield* service.send({
          account,
          body: { type: role },
          method: "PUT",
          params: { board: board_id, member: id },
          path: "/1/boards/{board}/members/{member}",
        });
      }
      return { board_id, role };
    })
);

export const removeBoardMemberLive = implement(
  removeBoardMember,
  ({ account, board_id, board_name, username }) =>
    Effect.gen(function* removing() {
      yield* requirePersonApproval(removeBoardMember);
      yield* note({ board_id });
      yield* isBoard({ account, id: board_id, name: board_name });
      const { id } = yield* memberCalled(account, username);
      yield* service.send({
        account,
        method: "DELETE",
        params: { board: board_id, member: id },
        path: "/1/boards/{board}/members/{member}",
      });
      return { board_id, username };
    })
);

const Membership = Schema.Struct({
  member: By,
  memberType: Schema.String,
  unconfirmed: Schema.optionalKey(Schema.Boolean),
});

export const listBoardMembersLive = implement(
  listBoardMembers,
  ({ account, board_id }) =>
    note({ board_id }).pipe(
      Effect.andThen(
        service.send({
          account,
          method: "GET",
          params: { board: board_id },
          path: "/1/boards/{board}/memberships",
          query: { member: true, member_fields: "fullName,username" },
        })
      ),
      service.as(Schema.Array(Membership)),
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
    `Invite ${email ?? `the Trello member ${username}`} to the Trello board ${quoted(board_name)} (${board_id}), as ${asAccount(account)}, as ${AS[role]}; they are told and see the whole board`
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
