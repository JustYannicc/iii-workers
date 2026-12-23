// A card copied, taken to another board, given members or deleted, once the person approved it and
// the card is the one they read about.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  asAsked,
  cardOf,
  heldTo,
  isCard,
  isList,
  isSeenBy,
  placed,
} from "./approved.ts";
import {
  Card,
  copyCard,
  deleteCard,
  describeCopyCard,
  describeDeleteCard,
  describeMoveCard,
  describeSetCardMembers,
  moveCard,
  setCardMembers,
} from "./contracts.ts";
import { note, service } from "./service.ts";
import { SEERS, seenBy } from "./visibility.ts";
import { membersOn } from "./who.ts";
import { fitted, quoted } from "./words.ts";

export const copyCardLive = implement(
  copyCard,
  ({
    keep,
    name,
    pos,
    to_another_board,
    to_board_name,
    to_list_id,
    to_list_name,
    to_public_board,
    to_workspace_board,
    ...card
  }) =>
    Effect.gen(function* copying() {
      yield* requirePersonApproval(copyCard);
      yield* note({ list_id: to_list_id });
      const { account } = card;
      // Trello copies by its own id for the card, never by a short link.
      const { id: idCardSource, idBoard } = yield* isCard(card);
      const target = yield* isList({
        account,
        board_name: to_board_name,
        id: to_list_id,
        name: to_list_name,
      });
      yield* heldTo(
        "list",
        to_list_id,
        (target.id !== idBoard) === to_another_board,
        "other_board"
      );
      yield* isSeenBy(
        account,
        target.id,
        seenBy({ to_public_board, to_workspace_board })
      );
      const made = yield* service
        .send({
          account,
          body: given({
            idCardSource,
            idList: to_list_id,
            keepFromSource: keep?.join(",") ?? "all",
            name,
            pos,
          }),
          method: "POST",
          path: "/1/cards",
        })
        .pipe(service.as(Card));
      yield* note({ card_id: made.id });
      yield* asAsked(
        "card",
        made.id,
        {
          list: [to_list_id, made.idList],
          name: [name, made.name],
        },
        "made"
      );
      return made;
    })
);

export const moveCardLive = implement(
  moveCard,
  ({
    pos,
    to_board_name,
    to_list_id,
    to_list_name,
    to_public_board,
    to_workspace_board,
    ...card
  }) =>
    Effect.gen(function* moving() {
      yield* requirePersonApproval(moveCard);
      yield* note({ card_id: card.card_id, list_id: to_list_id });
      const { account } = card;
      const { idBoard: from } = yield* isCard(card);
      const { id: idBoard } = yield* isList({
        account,
        board_name: to_board_name,
        id: to_list_id,
        name: to_list_name,
      });
      yield* heldTo("list", to_list_id, idBoard !== from, "other_board");
      yield* isSeenBy(
        account,
        idBoard,
        seenBy({ to_public_board, to_workspace_board })
      );
      const moved = yield* service
        .send({
          account,
          body: given({ idBoard, idList: to_list_id, pos }),
          method: "PUT",
          params: { card: card.card_id },
          path: "/1/cards/{card}",
        })
        .pipe(service.as(Card));
      yield* asAsked("card", card.card_id, {
        board: [idBoard, moved.idBoard],
        list: [to_list_id, moved.idList],
      });
      return moved;
    })
);

const sorted = (ids: readonly string[]) => ids.toSorted().join(",");

/** Usernames in one form: Trello takes them in any case. */
const namesOf = (usernames: readonly string[]) =>
  usernames.map((username) => username.toLowerCase());

export const setCardMembersLive = implement(
  setCardMembers,
  ({ taken_off, usernames, ...card }) =>
    Effect.gen(function* assigning() {
      yield* requirePersonApproval(setCardMembers);
      yield* note({ card_id: card.card_id, members: usernames.length });
      const { account } = card;
      const { idBoard } = yield* isCard(card);
      const there = yield* service
        .send({
          account,
          method: "GET",
          params: { card: card.card_id },
          path: "/1/cards/{card}/members",
          query: { fields: "username" },
        })
        .pipe(
          service.as(Schema.Array(Schema.Struct({ username: Schema.String })))
        );
      const wanted = namesOf(usernames);
      const off = there.filter(
        ({ username }) => !wanted.includes(username.toLowerCase())
      );
      yield* heldTo(
        "card",
        card.card_id,
        sorted(namesOf(off.map(({ username }) => username))) ===
          sorted(namesOf(taken_off)),
        "other_members"
      );
      const ids = yield* membersOn(account, idBoard, usernames);
      const changed = yield* service
        .send({
          account,
          body: { idMembers: ids.join(",") },
          method: "PUT",
          params: { card: card.card_id },
          path: "/1/cards/{card}",
        })
        .pipe(service.as(Card));
      yield* asAsked("card", card.card_id, {
        members: [sorted(ids), sorted(changed.idMembers)],
      });
      return changed;
    })
);

export const deleteCardLive = implement(deleteCard, (card) =>
  Effect.gen(function* deleting() {
    yield* requirePersonApproval(deleteCard);
    yield* note({ card_id: card.card_id });
    yield* isCard(card);
    yield* service.send({
      account: card.account,
      method: "DELETE",
      params: { card: card.card_id },
      path: "/1/cards/{card}",
    });
    return { id: card.card_id };
  })
);

/** What others may read or are told of, among what a copy can take along. */
const TELLING = ["comments", "attachments", "members"] as const;

/** Which of those a copy takes: all unless the call says otherwise. Labels and dates are in the call. */
const taking = (keep: readonly string[] = TELLING) => {
  const taken = TELLING.filter((one) => keep.includes(one));
  return taken.length === 0
    ? "without comments, attachments or members"
    : `with its ${taken.join(", ")}`;
};

const called = (name: string | undefined, most: number) =>
  name === undefined ? "" : `, called ${quoted(name, most)}`;

export const describeCopyCardLive = implementDescription(
  describeCopyCard,
  ({
    account,
    card_id,
    keep,
    name,
    pos,
    to_another_board,
    to_board_name,
    to_list_name,
    ...to
  }: typeof copyCard.input.Type) =>
    fitted(
      (most) =>
        `Copy ${cardOf(to, most)} to ${to_another_board ? "ANOTHER" : "the same"} board, ${quoted(to_board_name, most)}, list ${quoted(to_list_name, most)}${placed(pos)}${called(name, most)}, ${taking(keep)}: ${SEERS[seenBy(to)]} can then see it`,
      account,
      card_id
    )
);

export const describeMoveCardLive = implementDescription(
  describeMoveCard,
  ({
    account,
    card_id,
    pos,
    to_board_name,
    to_list_name,
    ...to
  }: typeof moveCard.input.Type) =>
    fitted(
      (most) =>
        `Move ${cardOf(to, most)}, with all on it, to ANOTHER board, ${quoted(to_board_name, most)}, list ${quoted(to_list_name, most)}${placed(pos)}: ${SEERS[seenBy(to)]} can then see it`,
      account,
      card_id
    )
);

/** People as the person reads them: as many as fit, at least one, and how many more. */
const people = (usernames: readonly string[], most: number) => {
  const shown: string[] = [];
  for (const username of usernames) {
    const next = quoted(username, most);
    if (shown.length > 0 && [...shown, next].join(", ").length > 2 * most) {
      break;
    }
    shown.push(next);
  }
  const more = usernames.length - shown.length;
  return `${shown.join(", ")}${more === 0 ? "" : ` and ${more} more`}`;
};

export const describeSetCardMembersLive = implementDescription(
  describeSetCardMembers,
  ({
    account,
    taken_off,
    usernames,
    ...card
  }: typeof setCardMembers.input.Type) =>
    fitted(
      (most) => {
        const off =
          taken_off.length === 0 ? "" : `Take off ${people(taken_off, most)}. `;
        const on = usernames.length === 0 ? "nobody" : people(usernames, most);
        return `${off}Then on ${cardOf(card, most)}: ${on}. Those put on or taken off are told`;
      },
      account,
      card.card_id
    )
);

export const describeDeleteCardLive = implementDescription(
  describeDeleteCard,
  ({ account, ...card }: typeof deleteCard.input.Type) =>
    fitted(
      (most) =>
        `Delete ${cardOf(card, most)} for good, with its comments, checklists and attachments, for everyone on the board`,
      account,
      card.card_id
    )
);

export const cardChangesLive = [
  copyCardLive,
  moveCardLive,
  setCardMembersLive,
  deleteCardLive,
  describeCopyCardLive,
  describeMoveCardLive,
  describeSetCardMembersLive,
  describeDeleteCardLive,
] as const;
