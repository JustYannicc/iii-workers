// Who is on a board: read, invited and taken off, both changes once the person approved it and the
// board is the one they read about.
import { Effect, Option } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { isBoard } from "./approved.ts";
import {
  describeInvite,
  describeRemoveBoardMember,
  invite,
  listBoardMembers,
  removeBoardMember,
} from "./contracts.ts";
import { AlreadyOnBoard, NotAsAsked } from "./failures.ts";
import { inviteLine, orRefused, removeMemberLine } from "./lines.ts";
import { note, requireScope, service } from "./service.ts";
import { memberCalled, membersOf } from "./who.ts";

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

export const describeInviteLive = implementDescription(
  describeInvite,
  orRefused(inviteLine, "Too long an address")
);

export const describeRemoveBoardMemberLive = implementDescription(
  describeRemoveBoardMember,
  orRefused(removeMemberLine, "Too long a username")
);

export const boardMembersLive = [
  inviteLive,
  removeBoardMemberLive,
  listBoardMembersLive,
  describeInviteLive,
  describeRemoveBoardMemberLive,
] as const;
