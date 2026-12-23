// A card copied or deleted, once the person approved it and the card is the one they read about.
import { given } from "connect/service";
import { Effect } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  asAccount,
  asAsked,
  cardOf,
  heldTo,
  isCard,
  isList,
  isSeenBy,
  placed,
  quoted,
  seenThere,
} from "./approved.ts";
import {
  Card,
  copyCard,
  deleteCard,
  describeCopyCard,
  describeDeleteCard,
} from "./contracts.ts";
import { note, service } from "./service.ts";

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
      yield* isSeenBy(account, target.id, {
        to_public_board,
        to_workspace_board,
      });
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

/** What a copy takes along: comments and attachments too, unless the call says otherwise. */
const taking = (keep: readonly string[] | undefined) =>
  keep === undefined
    ? "with everything on it, its comments and attachments too"
    : `with its ${keep.join(", ")}`;

/** Where a copy goes, and who then sees it. */
const target = (
  to: Pick<
    typeof copyCard.input.Type,
    | "to_another_board"
    | "to_board_name"
    | "to_public_board"
    | "to_workspace_board"
  >
) => {
  const where = to.to_another_board
    ? `of ANOTHER board, ${quoted(to.to_board_name)}`
    : "of the same board";
  return `${where}, ${seenThere(to, "the copy")}`;
};

export const describeCopyCardLive = implementDescription(
  describeCopyCard,
  ({
    account,
    keep,
    name,
    pos,
    to_another_board,
    to_board_name,
    to_list_name,
    to_public_board,
    to_workspace_board,
    ...card
  }: typeof copyCard.input.Type) =>
    `Copy ${cardOf(card)} into the list ${quoted(to_list_name)} ${target({ to_another_board, to_board_name, to_public_board, to_workspace_board })}${name === undefined ? "" : `, as ${quoted(name)}`}${placed(pos)}, ${taking(keep)}, as ${asAccount(account)}`
);

export const describeDeleteCardLive = implementDescription(
  describeDeleteCard,
  ({ account, ...card }: typeof deleteCard.input.Type) =>
    `Delete ${cardOf(card)} for good, as ${asAccount(account)}, with its comments, checklists and attachments, for everyone on the board`
);

export const cardChangesLive = [
  copyCardLive,
  deleteCardLive,
  describeCopyCardLive,
  describeDeleteCardLive,
] as const;
