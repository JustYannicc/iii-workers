// A card copied or deleted, once the person approved it and the card is the one they read about.
import { given } from "connect/service";
import { Effect } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { asAccount, isCard, isList, quoted } from "./approved.ts";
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
    account,
    card_id,
    card_name,
    keep,
    name,
    pos,
    to_list_id,
    to_list_name,
  }) =>
    Effect.gen(function* copying() {
      yield* requirePersonApproval(copyCard);
      yield* note({ list_id: to_list_id });
      // Trello copies by its own id for the card, never by a short link.
      const idCardSource = yield* isCard({
        account,
        id: card_id,
        name: card_name,
      });
      yield* isList({ account, id: to_list_id, name: to_list_name });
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
      return made;
    })
);

export const deleteCardLive = implement(
  deleteCard,
  ({ account, card_id, card_name }) =>
    Effect.gen(function* deleting() {
      yield* requirePersonApproval(deleteCard);
      yield* note({ card_id });
      yield* isCard({ account, id: card_id, name: card_name });
      yield* service.send({
        account,
        method: "DELETE",
        params: { card: card_id },
        path: "/1/cards/{card}",
      });
      return { id: card_id };
    })
);

export const describeCopyCardLive = implementDescription(
  describeCopyCard,
  ({
    account,
    card_id,
    card_name,
    keep,
    name,
    to_list_name,
  }: typeof copyCard.input.Type) =>
    `Copy the Trello card ${quoted(card_name)} (${card_id}) into the list ${quoted(to_list_name)}${name === undefined ? "" : ` as ${quoted(name)}`}, as ${asAccount(account)}, with ${keep?.join(", ") ?? "everything on it"}`
);

export const describeDeleteCardLive = implementDescription(
  describeDeleteCard,
  ({ account, card_id, card_name }: typeof deleteCard.input.Type) =>
    `Delete the Trello card ${quoted(card_name)} (${card_id}) for good, as ${asAccount(account)}, with its comments, checklists and attachments, for everyone on the board`
);

export const cardChangesLive = [
  copyCardLive,
  deleteCardLive,
  describeCopyCardLive,
  describeDeleteCardLive,
] as const;
