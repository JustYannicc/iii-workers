// Finding things without knowing the board: a search, and what Trello told the person about.
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { account, Failure, optional } from "./fields.ts";
import { Board, By, Card } from "./shapes.ts";

/** A card as the search answers it, which may leave out whether its date is done. */
export const FoundCard = Schema.Struct({
  ...Card.fields,
  dueComplete: Schema.optionalKey(Schema.Boolean),
});

export const find = defineFunction({
  description:
    "Searches the cards and boards the connected Trello account can see, in Trello's own search language: plain words, or operators such as @me, due:week, board:Roadmap or is:open. A full page may have more cards (more) or boards (boards_more). Pass next_page as page for cards when available.",
  error: Failure,
  id: "trello::search::find",
  input: Schema.Struct({
    account,
    board_id: optional(Id, "Only this board; every board unless given."),
    limit: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 1000, minimum: 1 })),
      "Most cards, and most boards, to return; 10 unless given."
    ),
    page: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 0 })),
      "Which page of cards, from 0."
    ),
    query: Schema.NonEmptyString.check(Schema.isMaxLength(16_384)).annotate({
      description: "What to look for. A word also finds words it begins.",
    }),
  }),
  output: Schema.Struct({
    boards: Schema.Array(Board),
    boards_more: Schema.Boolean,
    more: Schema.Boolean,
    next_page: Schema.NullOr(Schema.Int),
    cards: Schema.Array(FoundCard),
  }),
  readOnly: true,
});

const Named = Schema.Struct({ id: Id, name: Schema.String });

export const listNotifications = defineFunction({
  description:
    "Lists what Trello told the connected account about, the newest first: mentions, comments, dates coming up. It marks nothing as read. A full page may have more notifications. Pass next_page as page when available.",
  error: Failure,
  id: "trello::notifications::list",
  input: Schema.Struct({
    account,
    limit: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 1000, minimum: 1 })),
      "Most to return, 50 unless given."
    ),
    page: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 0 })),
      "Which page, from 0."
    ),
    show: optional(
      Schema.Literals(["all", "read", "unread"]),
      "Which: all (unless given), read or unread."
    ),
  }),
  output: Schema.Struct({
    more: Schema.Boolean,
    next_page: Schema.NullOr(Schema.Int),
    notifications: Schema.Array(
      Schema.Struct({
        board: optional(Named, "The board it is about."),
        by: optional(By, "Who did it."),
        card: optional(Named, "The card it is about."),
        date: Schema.String,
        id: Id,
        text: optional(Schema.String, "The words of a comment."),
        type: Schema.String.annotate({
          description: "What happened, such as mentionedOnCard or cardDueSoon.",
        }),
        unread: Schema.Boolean,
      })
    ),
  }),
  readOnly: true,
});
