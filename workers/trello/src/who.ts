// Who is on a board and who sees it: what decides whether a change reaches anyone but the person.
import { Effect, Schema } from "effect";

import { heldTo, seenByNow } from "./approved.ts";
import { NotWhatWasApproved } from "./failures.ts";
import { note, requireScope, service } from "./service.ts";
import { By } from "./shapes.ts";

const Membership = Schema.Struct({
  member: By,
  memberType: Schema.String,
  unconfirmed: Schema.optionalKey(Schema.Boolean),
});

/** Who is on a board, and as what. */
export const membersOf = (account: string | undefined, board: string) =>
  service
    .send({
      account,
      method: "GET",
      params: { board },
      path: "/1/boards/{board}/memberships",
      query: { member: true, member_fields: "fullName,username" },
    })
    .pipe(service.as(Schema.Array(Membership)));

const OnBoard = Schema.Struct({ idBoard: Schema.String });

/** The board a card is on. */
export const boardOfCard = (account: string | undefined, card: string) =>
  service
    .send({
      account,
      method: "GET",
      params: { card },
      path: "/1/cards/{card}",
      query: { fields: "idBoard" },
    })
    .pipe(
      service.as(OnBoard),
      Effect.map(({ idBoard }) => idBoard)
    );

/** The board a list is on. */
export const boardOfList = (account: string | undefined, list: string) =>
  service
    .send({
      account,
      method: "GET",
      params: { list },
      path: "/1/lists/{list}",
      query: { fields: "idBoard" },
    })
    .pipe(
      service.as(OnBoard),
      Effect.map(({ idBoard }) => idBoard)
    );

/** Whether these are the person and nobody else, invited or not. */
const areAlone = Effect.fnUntraced(function* areAlone(
  account: string | undefined,
  members: readonly (typeof Membership.Type)[]
) {
  const { identity } = yield* service.find(account);
  return (
    members.length > 0 &&
    members.every(({ member }) => member.id === identity.id)
  );
});

/** What decides whether an Enterprise's admins see a board; left out is not the same as none. */
const BoardOwned = Schema.Struct({
  enterpriseOwned: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  idOrganization: Schema.NullOr(Schema.String),
});
const WorkspaceOwned = Schema.Struct({
  idEnterprise: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

/** Whether nobody but the person is above the board: in its Workspace, or an Enterprise over it. */
const nobodyAbove = Effect.fnUntraced(function* nobodyAbove(
  account: string | undefined,
  board: string
) {
  const { enterpriseOwned, idOrganization } = yield* service
    .send({
      account,
      method: "GET",
      params: { board },
      path: "/1/boards/{board}",
      query: { fields: "enterpriseOwned,idOrganization" },
    })
    .pipe(service.as(BoardOwned));
  // In no Workspace, this is all that says whether an Enterprise's admins see it. Trello's reference
  // has the field on a board but not among those to ask for, so in one the Workspace's word will do.
  if (idOrganization === null || (enterpriseOwned ?? false)) {
    return enterpriseOwned === false;
  }
  yield* requireScope(account, "read:organization:trello");
  const { idEnterprise } = yield* service
    .send({
      account,
      method: "GET",
      params: { workspace: idOrganization },
      path: "/1/organizations/{workspace}",
      query: { fields: "idEnterprise" },
    })
    .pipe(service.as(WorkspaceOwned));
  if (idEnterprise !== null) {
    return false;
  }
  const members = yield* service
    .send({
      account,
      method: "GET",
      params: { workspace: idOrganization },
      path: "/1/organizations/{workspace}/memberships",
      query: { member: true },
    })
    .pipe(service.as(Schema.Array(Membership)));
  return yield* areAlone(account, members);
});

/**
 * Whether nobody but the person sees a board: it is private, nobody else is on it, none is in its
 * Workspace, and no Enterprise is above either. The admins of a paid Workspace see its private
 * boards without being on them
 * (https://support.atlassian.com/trello/docs/workspace-admin-capabilities/), and an Enterprise's
 * admins see those of its Workspaces without being listed there. What Trello leaves out or refuses
 * to say of who is above it counts as somebody.
 */
export const isAloneOn = Effect.fnUntraced(function* isAloneOn(
  account: string | undefined,
  board: string
) {
  const level = yield* seenByNow(account, board);
  // Trello's reference calls a board its members alone see private in one place, board in another.
  if (level !== "private" && level !== "board") {
    return false;
  }
  if (!(yield* areAlone(account, yield* membersOf(account, board)))) {
    return false;
  }
  return yield* nobodyAbove(account, board).pipe(
    Effect.tapError(({ _tag }) => note({ above_unread: _tag })),
    Effect.orElseSucceed(() => false)
  );
});

const sameName = (one: string | null | undefined, other: string) =>
  one?.toLowerCase() === other.toLowerCase();

/** The member a username names. Trello also answers an id there, whose username is another. */
export const memberCalled = Effect.fnUntraced(function* memberCalled(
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
  yield* heldTo("member", username, sameName(found.username, username));
  return found.id;
});

/** The ids of the board's members these usernames name; one who is not on the board fails. */
export const membersOn = Effect.fnUntraced(function* membersOn(
  account: string | undefined,
  board: string,
  usernames: readonly string[]
) {
  if (usernames.length === 0) {
    return [];
  }
  const members = yield* membersOf(account, board);
  const ids: string[] = [];
  for (const username of usernames) {
    const found = members.find(({ member }) =>
      sameName(member.username, username)
    );
    if (found === undefined) {
      return yield* new NotWhatWasApproved({
        id: username,
        reason: "not_on_board",
        what: "member",
      });
    }
    ids.push(found.member.id);
  }
  return ids;
});
