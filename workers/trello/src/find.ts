// The search and the notifications: one request each.

import { Effect, Schema } from "effect";
import type { Types } from "effect";
import { implement } from "iii-effect";

import {
  Board,
  By,
  Card,
  fieldsOf,
  find,
  FoundCard,
  listNotifications,
} from "./contracts.ts";
import { note, service } from "./service.ts";

const Found = Schema.Struct({
  boards: Schema.optionalKey(Schema.Array(Board)),
  cards: Schema.optionalKey(Schema.Array(FoundCard)),
});

const paging = (count: number, size: number, page = 0) => ({
  more: count >= size,
  next_page: count >= size && page < 100 ? page + 1 : null,
});

export const findLive = implement(
  find,
  ({ account, board_id, limit, page, query }) =>
    service
      .send({
        account,
        method: "GET",
        path: "/1/search",
        query: {
          board_fields: fieldsOf(Board),
          boards_limit: limit,
          card_fields: fieldsOf(Card),
          cards_limit: limit,
          cards_page: page,
          idBoards: board_id,
          modelTypes: "cards,boards",
          partial: true,
          query,
        },
      })
      .pipe(
        service.as(Found),
        Effect.map(({ boards = [], cards = [] }) => ({
          boards,
          boards_more: boards.length >= (limit ?? 10),
          cards,
          ...paging(cards.length, limit ?? 10, page),
        })),
        Effect.tap(({ boards, cards }) =>
          note({ boards: boards.length, cards: cards.length })
        )
      )
);

const About = Schema.optionalKey(
  Schema.Struct({
    id: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(Schema.String),
  })
);

const NotificationAnswer = Schema.Struct({
  data: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        board: About,
        card: About,
        text: Schema.optionalKey(Schema.String),
      })
    )
  ),
  date: Schema.String,
  id: Schema.String,
  memberCreator: Schema.optionalKey(Schema.NullOr(By)),
  type: Schema.String,
  unread: Schema.Boolean,
});

type Notification = Types.Mutable<
  (typeof listNotifications.output.Type)["notifications"][number]
>;

/** A board or card a notification names, when it names it whole: a private one may be cut short. */
const named = (about: typeof About.Type | undefined) =>
  about?.id === undefined || about.name === undefined
    ? undefined
    : { id: about.id, name: about.name };

const toNotification = ({
  data,
  date,
  id,
  memberCreator,
  type,
  unread,
}: typeof NotificationAnswer.Type): Notification => {
  const kept: Notification = { date, id, type, unread };
  const board = named(data?.board);
  const card = named(data?.card);
  const by = memberCreator ?? undefined;
  if (board !== undefined) {
    kept.board = board;
  }
  if (card !== undefined) {
    kept.card = card;
  }
  if (by !== undefined) {
    kept.by = by;
  }
  if (data?.text !== undefined) {
    kept.text = data.text;
  }
  return kept;
};

export const listNotificationsLive = implement(
  listNotifications,
  ({ account, limit, page, show }) =>
    service
      .send({
        account,
        method: "GET",
        path: "/1/members/me/notifications",
        query: {
          fields: "data,date,type,unread",
          limit,
          memberCreator_fields: "fullName,username",
          page,
          read_filter: show,
        },
      })
      .pipe(
        service.as(Schema.Array(NotificationAnswer)),
        Effect.tap((found) => note({ notifications: found.length })),
        Effect.map((found) => ({
          ...paging(found.length, limit ?? 50, page),
          notifications: found.map(toNotification),
        }))
      )
);

export const findingLive = [findLive, listNotificationsLive] as const;
