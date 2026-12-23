// Lists (columns) added, renamed, archived and moved, each on the person's approval of exactly
// that call (`onBehalf: "sends"`). Trello has no way to delete a list.
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import { ChangeFailure } from "./failures.ts";
import {
  account,
  ASKS,
  nameNow,
  onBoard,
  optional,
  position,
  seenBy,
} from "./fields.ts";
import { List } from "./shapes.ts";

export const createList = defineFunction({
  approvalDescribe: describeId({ id: "trello::lists::create" }),
  description: `Adds a list (column) to a Trello board. ${ASKS}`,
  error: ChangeFailure,
  id: "trello::lists::create",
  input: Schema.Struct({
    ...onBoard,
    name: Schema.NonEmptyString.annotate({ description: "The list's name." }),
    pos: position,
  }),
  onBehalf: "sends",
  output: List,
});

export const updateList = defineFunction({
  approvalDescribe: describeId({ id: "trello::lists::update" }),
  description: `Renames a list of a Trello board, archives it with its cards (closed: true) or brings it back, or moves it: to the first or last place, or to another board. Fields left out stay. ${ASKS}`,
  error: ChangeFailure,
  id: "trello::lists::update",
  input: Schema.Struct({
    account,
    board_name: nameNow("list's board"),
    closed: optional(
      Schema.Boolean,
      "true archives the list, false brings it back."
    ),
    id: Id,
    name: optional(Schema.NonEmptyString, "The list's new name."),
    name_now: nameNow("list"),
    pos: position,
    to_board_id: optional(
      Id,
      "Moves it, with its cards, to this board. Give to_board_name, to_public_board and to_workspace_board with it."
    ),
    to_board_name: Schema.optionalKey(nameNow("other board")),
    to_public_board: Schema.optionalKey(seenBy.to_public_board),
    to_workspace_board: Schema.optionalKey(seenBy.to_workspace_board),
  }).check(
    Schema.makeFilter((input) => {
      const { closed, name, pos, to_board_id } = input;
      const move = [
        to_board_id,
        input.to_board_name,
        input.to_public_board,
        input.to_workspace_board,
      ].filter((value) => value !== undefined);
      if (move.length !== 0 && move.length !== 4) {
        return "give to_board_id, to_board_name, to_public_board and to_workspace_board together";
      }
      return [closed, name, pos, to_board_id].some(
        (value) => value !== undefined
      )
        ? true
        : "give at least one of name, closed, pos and to_board_id";
    })
  ),
  onBehalf: "sends",
  output: List,
});

/** What the person approving each reads; approval-gate calls them. They change nothing. */
export const describeCreateList = describeContract(createList);
export const describeUpdateList = describeContract(updateList);
