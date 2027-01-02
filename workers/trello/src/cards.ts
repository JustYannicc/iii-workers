// Cards read, made and changed. Trello takes a card's labels as comma-separated ids, so a list is
// joined before it is sent. Putting someone on a card, or taking it to another board, is left to
// the functions that ask.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import { handedBack, momentOf, wordsBefore } from "./approved.ts";
import { AsksFirst } from "./asks-first.ts";
import {
  Card,
  createCard,
  fieldsOf,
  getCard,
  listCards,
  moveCard,
  setCardMembers,
  updateCard,
} from "./contracts.ts";
import { note, service } from "./service.ts";
import { boardOfCard, boardOfList } from "./who.ts";

const CARD_FIELDS = fieldsOf(Card);

/** A card's fields under Trello's names, only those given. */
const cardBody = ({
  due_complete,
  label_ids,
  list_id,
  ...same
}: {
  readonly desc?: string;
  readonly due?: string | null;
  readonly due_complete?: boolean;
  readonly closed?: boolean;
  readonly label_ids?: readonly string[];
  readonly list_id?: string;
  readonly name?: string;
  readonly pos?: "top" | "bottom";
}) =>
  given({
    ...same,
    dueComplete: due_complete,
    idLabels: label_ids?.join(","),
    idList: list_id,
  });

// Keep Trello's board order within a window. The last card by position need not
// be the oldest, and "before" refers to creation time, not position.
const cardPage = (
  window: readonly Card[],
  before: string,
  offset: number,
  limit: number
) => {
  const cards: Card[] = [];
  let bytes = 0;
  for (const card of window.slice(offset, offset + limit)) {
    bytes += Buffer.byteLength(JSON.stringify(card)) + 1;
    if (cards.length > 0 && bytes > 96_000) {
      break;
    }
    cards.push(card);
  }
  const next = offset + cards.length;
  if (next < window.length) {
    return { cards, more: true, next_cursor: `${before}:${next}` };
  }
  if (window.length < 1000) {
    return { cards, more: false, next_cursor: null };
  }
  const [oldest = ""] = window.map(({ id }) => id).toSorted();
  return { cards, more: true, next_cursor: `${oldest}:0` };
};

export const listCardsLive = implement(
  listCards,
  ({ account, board_id, cursor = ":0", filter, limit = 50, list_id }) => {
    const [before = "", offset] = cursor.split(":");
    return note({ board_id, list_id }).pipe(
      Effect.andThen(
        service.send({
          account,
          method: "GET",
          // The contract lets through exactly one of the two.
          ...(board_id === undefined
            ? {
                params: { list_id: list_id ?? "" },
                path: "/1/lists/{list_id}/cards",
              }
            : {
                params: { board_id, filter: filter ?? "open" },
                path: "/1/boards/{board_id}/cards/{filter}",
              }),
          query: { before: before || undefined, fields: CARD_FIELDS },
        })
      ),
      service.as(Schema.Array(Card)),
      Effect.map((cards) => {
        // If Trello ignored before, do not hand back the same window forever.
        if (before && cards.some(({ id }) => id >= before)) {
          return { cards: [], more: true, next_cursor: null };
        }
        return cardPage(cards, before, Number(offset), limit);
      }),
      Effect.tap(({ cards }) => note({ cards: cards.length }))
    );
  }
);

export const getCardLive = implement(getCard, ({ account, id }) =>
  note({ card_id: id }).pipe(
    Effect.andThen(
      service.send({
        account,
        method: "GET",
        params: { id },
        path: `/1/cards/{id}`,
        query: { fields: CARD_FIELDS },
      })
    ),
    service.as(Card)
  )
);

/** What an update of a card may replace, under the names it takes them by. */
const CardThere = Schema.Struct({
  desc: Card.fields.desc,
  due: Card.fields.due,
  idLabels: Card.fields.idLabels,
  idList: Card.fields.idList,
  name: Card.fields.name,
});
const replaceable = (account: string | undefined, id: string) =>
  service
    .send({
      account,
      method: "GET",
      params: { id },
      path: "/1/cards/{id}",
      query: { fields: "desc,due,idLabels,idList,name" },
    })
    .pipe(
      service.as(CardThere),
      Effect.map(({ idLabels, idList, ...same }) => ({
        ...same,
        label_ids: idLabels,
        list_id: idList,
      }))
    );

/** Refuses to put anyone on a card from a function that does not ask. */
const membersAsk = (card: { readonly id?: string } = {}) =>
  new AsksFirst({
    ...card,
    function_id: setCardMembers.id,
    reason: "members",
  });

export const createCardLive = implement(
  createCard,
  ({ account, member_ids = [], ...fields }) =>
    Effect.gen(function* creating() {
      yield* note({ list_id: fields.list_id });
      if (member_ids.length > 0) {
        return yield* membersAsk();
      }
      const made = yield* service
        .send({
          account,
          body: cardBody(fields),
          method: "POST",
          path: "/1/cards",
        })
        .pipe(service.as(Card));
      yield* note({ card_id: made.id });
      return made;
    })
);

/** Labels in one form: Trello keeps them in an order of its own, each once. */
const joined = (ids: readonly string[]) =>
  [...new Set(ids)].toSorted().join(",");

export const updateCardLive = implement(
  updateCard,
  ({ account, id, member_ids, ...fields }) =>
    Effect.gen(function* updating() {
      const body = cardBody(fields);
      // Which fields changed, never what they were changed to.
      yield* note({ card_id: id, changed: Object.keys(body).join(",") });
      if (member_ids !== undefined) {
        return yield* membersAsk({ id });
      }
      if (
        fields.list_id !== undefined &&
        (yield* boardOfList(account, fields.list_id)) !==
          (yield* boardOfCard(account, id))
      ) {
        return yield* new AsksFirst({
          function_id: moveCard.id,
          id,
          reason: "other_board",
        });
      }
      const before = yield* wordsBefore(
        fields,
        ["desc", "due", "label_ids", "list_id", "name"],
        replaceable(account, id)
      );
      const changed = yield* service
        .send({
          account,
          body,
          method: "PUT",
          params: { id },
          path: `/1/cards/{id}`,
        })
        .pipe(service.as(Card));
      return yield* handedBack("card", id, changed, before, {
        closed: [fields.closed, changed.closed],
        description: [fields.desc, changed.desc],
        due: [momentOf(fields.due), momentOf(changed.due)],
        due_complete: [fields.due_complete, changed.dueComplete],
        labels: [
          fields.label_ids === undefined ? undefined : joined(fields.label_ids),
          joined(changed.idLabels),
        ],
        list: [fields.list_id, changed.idList],
        name: [fields.name, changed.name],
      });
    })
);
