// Who is on a board and who sees it: what decides whether a change reaches anyone but the person.
import { Effect, Schema } from "effect";

import { heldTo } from "./approved.ts";
import { NotWhatWasApproved } from "./failures.ts";
import { service } from "./service.ts";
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

/** Whether the person is on the board and nobody else is, invited or not. */
export const isAloneOn = Effect.fnUntraced(function* isAloneOn(
  account: string | undefined,
  board: string
) {
  const members = yield* membersOf(account, board);
  const { identity } = yield* service.find(account);
  return (
    members.length > 0 &&
    members.every(({ member }) => member.id === identity.id)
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
