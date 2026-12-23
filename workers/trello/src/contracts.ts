// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Trello account; without it the default account is used.
// Outputs keep Trello's own field names, so what a person sees in Trello's API docs holds here.
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { account, Failure, optional } from "./fields.ts";
import { Board, Card, Comment, List, Member } from "./shapes.ts";

export {
  ChangedBoard,
  createBoard,
  deleteBoard,
  describeCreateBoard,
  describeDeleteBoard,
  describeInvite,
  describeRemoveBoardMember,
  describeUpdateBoard,
  invite,
  listBoardMembers,
  listWorkspaces,
  removeBoardMember,
  updateBoard,
} from "./board-contracts.ts";
export {
  createList,
  describeCreateList,
  describeUpdateList,
  updateList,
} from "./list-contracts.ts";
export {
  copyCard,
  deleteCard,
  describeCopyCard,
  describeDeleteCard,
} from "./card-contracts.ts";
export {
  createCheckItem,
  createChecklist,
  deleteCheckItem,
  deleteChecklist,
  describeCreateCheckItem,
  describeCreateChecklist,
  describeDeleteCheckItem,
  describeDeleteChecklist,
  describeUpdateCheckItem,
  listChecklists,
  updateCheckItem,
} from "./checklist-contracts.ts";
export {
  deleteComment,
  describeDeleteComment,
  describeUpdateComment,
  listComments,
  updateComment,
} from "./comment-contracts.ts";
export {
  createLabel,
  deleteLabel,
  describeCreateLabel,
  describeDeleteLabel,
  describeUpdateLabel,
  listLabels,
  updateLabel,
} from "./label-contracts.ts";
export {
  createAttachment,
  deleteAttachment,
  describeCreateAttachment,
  describeDeleteAttachment,
  listAttachments,
} from "./attachment-contracts.ts";
export { find, FoundCard, listNotifications } from "./find-contracts.ts";
export {
  AlreadyOnBoard,
  GuestsAffected,
  NotAsAsked,
  NotWhatWasApproved,
  NoWorkspace,
} from "./failures.ts";
export { Failure } from "./fields.ts";
export {
  Attachment,
  Board,
  By,
  Card,
  CheckItem,
  Checklist,
  Comment,
  fieldsOf,
  Label,
  List,
  Member,
} from "./shapes.ts";
export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export { NeedsPersonApproval } from "person-approval/contract";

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
