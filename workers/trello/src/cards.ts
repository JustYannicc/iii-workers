import { given, Id } from "connect/service";
// Cards and their comments: one request through connect each. Trello takes a card's labels and
// members as comma-separated ids, so lists are joined before they are sent.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import {
  Card,
  createCard,
  createComment,
  fieldsOf,
  getCard,
  listCards,
  updateCard,
} from "./contracts.ts";
import { note, service } from "./service.ts";

const CARD_FIELDS = fieldsOf(Card);

const joined = (ids: readonly string[] | undefined) => ids?.join(",");

/** A card's fields under Trello's names, only those given. */
const cardBody = ({
  due_complete,
  label_ids,
  list_id,
  member_ids,
  ...same
}: {
  readonly desc?: string;
  readonly due?: string | null;
  readonly due_complete?: boolean;
  readonly closed?: boolean;
  readonly label_ids?: readonly string[];
  readonly list_id?: string;
  readonly member_ids?: readonly string[];
  readonly name?: string;
  readonly pos?: "top" | "bottom";
}) =>
  given({
    ...same,
    dueComplete: due_complete,
    idLabels: joined(label_ids),
    idList: list_id,
    idMembers: joined(member_ids),
  });

export const listCardsLive = implement(
  listCards,
  ({ account, board_id, filter, list_id }) =>
    note({ board_id, list_id }).pipe(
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
          query: { fields: CARD_FIELDS },
        })
      ),
      service.as(Schema.Array(Card)),
      Effect.tap((cards) => note({ cards: cards.length })),
      Effect.map((cards) => ({ cards }))
    )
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

export const createCardLive = implement(createCard, ({ account, ...fields }) =>
  note({ list_id: fields.list_id }).pipe(
    Effect.andThen(
      service.send({
        account,
        body: cardBody(fields),
        method: "POST",
        path: "/1/cards",
      })
    ),
    service.as(Card),
    Effect.tap(({ id }) => note({ card_id: id }))
  )
);

export const updateCardLive = implement(
  updateCard,
  ({ account, id, ...fields }) => {
    const body = cardBody(fields);
    // Which fields changed, never what they were changed to.
    return note({ card_id: id, changed: Object.keys(body).join(",") }).pipe(
      Effect.andThen(
        service.send({
          account,
          body,
          method: "PUT",
          params: { id },
          path: `/1/cards/{id}`,
        })
      ),
      service.as(Card)
    );
  }
);

// A comment is a commentCard action; its text sits under data.
const CommentAction = Schema.Struct({
  data: Schema.Struct({ text: Schema.String }),
  date: Schema.String,
  id: Id,
});

export const createCommentLive = implement(
  createComment,
  ({ account, card_id, text }) =>
    note({ card_id }).pipe(
      Effect.andThen(
        service.send({
          account,
          body: { text },
          method: "POST",
          params: { card_id },
          path: `/1/cards/{card_id}/actions/comments`,
        })
      ),
      service.as(CommentAction),
      Effect.tap(({ id }) => note({ comment_id: id })),
      Effect.map(({ data, date, id }) => ({ date, id, text: data.text }))
    )
);
