/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Trello account; without it the default account is used.
// Outputs keep Trello's own field names, so what a person sees in Trello's API docs holds here.
import { Schema } from "effect";
import { defineFunction } from "iii-effect";
import { Id } from "signalbox-connect/service";

import { service } from "./service.ts";

export { ServiceRefused, UnexpectedAnswer } from "signalbox-connect/service";

/** What any Trello function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
const { account } = service;
const optional = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));

/** Trello's `fields` parameter for a shape: its keys but `id`, which always comes. */
export const fieldsOf = (shape: { readonly fields: object }) =>
  Object.keys(shape.fields)
    .filter((key) => key !== "id")
    .join(",");

export const Member = Schema.Struct({
  fullName: Schema.String,
  id: Id,
  url: Schema.String,
  username: Schema.String,
});
export type Member = typeof Member.Type;

export const Board = Schema.Struct({
  closed: Schema.Boolean.annotate({ description: "Whether it is archived." }),
  dateLastActivity: Schema.NullOr(Schema.String),
  desc: Schema.String,
  id: Id,
  idOrganization: Schema.NullOr(Schema.String).annotate({
    description: "The Workspace it belongs to, if any.",
  }),
  name: Schema.String,
  url: Schema.String,
});
export type Board = typeof Board.Type;

export const List = Schema.Struct({
  closed: Schema.Boolean.annotate({ description: "Whether it is archived." }),
  id: Id,
  idBoard: Id,
  name: Schema.String,
  pos: Schema.Finite.annotate({
    description: "Its place on the board; lower comes first.",
  }),
});
export type List = typeof List.Type;

export const Label = Schema.Struct({
  color: Schema.NullOr(Schema.String),
  id: Id,
  name: Schema.NullOr(Schema.String),
});

export const Card = Schema.Struct({
  closed: Schema.Boolean.annotate({ description: "Whether it is archived." }),
  dateLastActivity: Schema.String,
  desc: Schema.String.annotate({ description: "The description, Markdown." }),
  due: Schema.NullOr(Schema.String).annotate({
    description: "When it is due, as an ISO 8601 time.",
  }),
  dueComplete: Schema.Boolean,
  id: Id,
  idBoard: Id,
  idLabels: Schema.Array(Id),
  idList: Id,
  idMembers: Schema.Array(Id).annotate({
    description: "The members on the card.",
  }),
  labels: Schema.Array(Label),
  name: Schema.String,
  pos: Schema.Finite.annotate({
    description: "Its place in its list; lower comes first.",
  }),
  url: Schema.String,
});
export type Card = typeof Card.Type;

export const Comment = Schema.Struct({
  date: Schema.String,
  id: Id,
  text: Schema.String,
});
export type Comment = typeof Comment.Type;

const Filter = Schema.Literals(["open", "closed", "all"]);

export const getMember = defineFunction({
  description:
    "Reads a Trello member: who the connected account is, or another member by id or username.",
  error: Failure,
  id: "trello::members::get",
  input: Schema.Struct({
    account,
    id: optional(
      Id,
      "A member's id or username. Leave out for the connected account itself."
    ),
  }),
  output: Member,
  readOnly: true,
});

export const listBoards = defineFunction({
  description: "Lists the boards the connected Trello account is a member of.",
  error: Failure,
  id: "trello::boards::list",
  input: Schema.Struct({
    account,
    filter: optional(
      Schema.Literals([...Filter.literals, "starred"]),
      "Which boards: open (the default), closed (archived), all, or starred."
    ),
  }),
  output: Schema.Struct({ boards: Schema.Array(Board) }),
  readOnly: true,
});

export const listLists = defineFunction({
  description: "Lists the lists (columns) of one Trello board, in board order.",
  error: Failure,
  id: "trello::lists::list",
  input: Schema.Struct({
    account,
    board_id: Id.annotate({ description: "The board's id or short link." }),
    filter: optional(
      Filter,
      "Which lists: open (the default), closed (archived), or all."
    ),
  }),
  output: Schema.Struct({ lists: Schema.Array(List) }),
  readOnly: true,
});

export const listCards = defineFunction({
  description:
    "Lists the cards of one Trello board or of one list. Give exactly one of board_id and list_id.",
  error: Failure,
  id: "trello::cards::list",
  input: Schema.Struct({
    account,
    board_id: optional(
      Id,
      "The board whose cards to list, by id or short link."
    ),
    filter: optional(
      Filter,
      "Which cards of a board: open (the default), closed (archived), or all. Only with board_id."
    ),
    list_id: optional(Id, "The list whose open cards to list."),
  }).check(
    Schema.makeFilter(({ board_id, filter, list_id }) => {
      if ((board_id === undefined) === (list_id === undefined)) {
        return "give exactly one of board_id and list_id";
      }
      return filter !== undefined && list_id !== undefined
        ? "filter only applies with board_id"
        : true;
    })
  ),
  output: Schema.Struct({ cards: Schema.Array(Card) }),
  readOnly: true,
});

export const getCard = defineFunction({
  description: "Reads one Trello card by its id or short link.",
  error: Failure,
  id: "trello::cards::get",
  input: Schema.Struct({ account, id: Id }),
  output: Card,
  readOnly: true,
});

const due = optional(
  Schema.NullOr(Schema.String),
  "When it is due, as an ISO 8601 time such as 2026-12-24T17:00:00Z; null clears it."
);
const position = optional(
  Schema.Literals(["top", "bottom"]),
  "Where in the list it goes."
);
const labelIds = optional(
  Schema.Array(Id),
  "The ids of the board's labels to put on it; replaces the ones it has."
);
const memberIds = optional(
  Schema.Array(Id),
  "The ids of the members to put on it; replaces the ones it has."
);

export const createCard = defineFunction({
  description: "Creates a card in a list of a Trello board.",
  error: Failure,
  id: "trello::cards::create",
  input: Schema.Struct({
    account,
    desc: optional(Schema.String, "The description, Markdown."),
    due,
    label_ids: labelIds,
    list_id: Id.annotate({ description: "The list to put it in." }),
    member_ids: memberIds,
    name: Schema.NonEmptyString.annotate({ description: "The card's title." }),
    pos: position,
  }),
  output: Card,
});

export const updateCard = defineFunction({
  description:
    "Changes one Trello card: its title, description, due date, labels or members, moves it to another list, or archives it. Fields left out stay as they are.",
  error: Failure,
  id: "trello::cards::update",
  input: Schema.Struct({
    account,
    closed: optional(
      Schema.Boolean,
      "true archives the card, false brings it back."
    ),
    desc: optional(Schema.String, "The new description, Markdown."),
    due,
    due_complete: optional(
      Schema.Boolean,
      "Whether the due date is marked done."
    ),
    id: Id,
    label_ids: labelIds,
    list_id: optional(Id, "Moves it to this list."),
    member_ids: memberIds,
    name: optional(Schema.NonEmptyString, "The card's new title."),
    pos: position,
  }).check(
    Schema.makeFilter(({ account: _account, id: _id, ...fields }) =>
      Object.values(fields).some((value) => value !== undefined)
        ? true
        : "give at least one field to change"
    )
  ),
  output: Card,
});

export const createComment = defineFunction({
  description:
    "Adds a comment to a Trello card, in the connected account's name.",
  error: Failure,
  id: "trello::comments::create",
  input: Schema.Struct({
    account,
    card_id: Id.annotate({ description: "The card to comment on." }),
    text: Schema.NonEmptyString.annotate({
      description: "The comment, Markdown.",
    }),
  }),
  output: Comment,
});
