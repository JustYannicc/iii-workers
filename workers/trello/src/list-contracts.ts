// Lists (columns) added, renamed, archived and moved. On its own board that can be taken back and
// runs (`onBehalf: "nobody_else"`); moving one to another board shows its cards to others, and runs
// only on the person's approval of exactly that call (`onBehalf: "sends"`). Trello has no way to
// delete a list.
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";
import { takesOnly } from "person-approval/line";

import { ChangeFailure, RunFailure, RunsOrAsks } from "./failures.ts";
import {
  account,
  ASKS,
  changesSomething,
  HANDS_BACK,
  handsBack,
  nameNow,
  onBoard,
  optional,
  position,
  seenBy,
} from "./fields.ts";
import { List } from "./shapes.ts";

const MOVE = "trello::lists::move";

export const createList = defineFunction({
  description:
    "Adds a list (column) to a Trello board. trello::lists::update archives it.",
  error: RunFailure,
  id: "trello::lists::create",
  input: takesOnly(
    Schema.Struct({
      account,
      board_id: onBoard.board_id,
      name: Schema.NonEmptyString.annotate({ description: "The list's name." }),
      pos: position,
    })
  ),
  onBehalf: "nobody_else",
  output: List,
});

export const updateList = defineFunction({
  description: `Renames a list of a Trello board, archives it with its cards (closed: true) or brings it back, or puts it first or last. Fields left out stay. ${HANDS_BACK} Another board fails with AsksFirst, changing nothing: ${MOVE} does that.`,
  error: RunsOrAsks,
  id: "trello::lists::update",
  input: takesOnly(
    Schema.Struct({
      account,
      closed: optional(
        Schema.Boolean,
        "true archives the list, false brings it back."
      ),
      id: Id,
      name: optional(Schema.NonEmptyString, "The list's new name."),
      pos: position,
      to_board_id: optional(Id, `Not taken here: ${MOVE} moves it.`),
    })
  ).check(changesSomething("name", "closed", "pos", "to_board_id")),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    ...List.fields,
    ...handsBack({ name: Schema.optionalKey(Schema.String) }),
  }),
});

export const moveList = defineFunction({
  approvalDescribe: describeId({ id: MOVE }),
  description: `Moves a list of a Trello board, with its cards, to another board, whose members then see them. The cards' history stays behind, and members who are not on that board come off them. ${ASKS}`,
  error: ChangeFailure,
  id: MOVE,
  input: takesOnly(
    Schema.Struct({
      ...seenBy,
      account,
      board_name: nameNow("list's board"),
      id: Id,
      name_now: nameNow("list"),
      pos: position,
      to_board_id: Id.annotate({ description: "The board it goes to." }),
      to_board_name: nameNow("other board"),
    })
  ),
  onBehalf: "sends",
  output: List,
});

/** What the person approving a move reads; approval-gate calls it. It changes nothing. */
export const describeMoveList = describeContract(moveList);
