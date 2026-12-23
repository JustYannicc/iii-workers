// Lists added, renamed, archived and moved. A move to another board waits for the person's
// approval, then checks the list and the board are the ones they read about.
import { given } from "connect/service";
import { Effect } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  asAccount,
  asAsked,
  isBoard,
  isList,
  isSeenBy,
  placed,
  quoted,
  readBoard,
  seenThere,
} from "./approved.ts";
import { AsksFirst } from "./asks-first.ts";
import {
  createList,
  describeMoveList,
  List,
  moveList,
  updateList,
} from "./contracts.ts";
import { note, service } from "./service.ts";

export const createListLive = implement(
  createList,
  ({ account, board_id, name, pos }) =>
    Effect.gen(function* creating() {
      yield* note({ board_id });
      const { id: idBoard } = yield* readBoard(account, board_id);
      const made = yield* service
        .send({
          account,
          body: given({ idBoard, name, pos }),
          method: "POST",
          path: "/1/lists",
        })
        .pipe(service.as(List));
      yield* note({ list_id: made.id });
      yield* asAsked(
        "list",
        made.id,
        {
          board: [idBoard, made.idBoard],
          name: [name, made.name],
        },
        "made"
      );
      return made;
    })
);

/** Sends what changes and holds Trello's answer to it. */
const sendChange = Effect.fnUntraced(function* sendChange(
  account: string | undefined,
  id: string,
  changes: {
    readonly closed?: boolean | undefined;
    readonly idBoard?: string | undefined;
    readonly name?: string | undefined;
    readonly pos?: "top" | "bottom" | undefined;
  }
) {
  const changed = yield* service
    .send({
      account,
      body: given(changes),
      method: "PUT",
      params: { list: id },
      path: "/1/lists/{list}",
    })
    .pipe(service.as(List));
  yield* asAsked("list", id, {
    board: [changes.idBoard, changed.idBoard],
    closed: [changes.closed, changed.closed],
    name: [changes.name, changed.name],
  });
  return changed;
});

export const updateListLive = implement(
  updateList,
  ({ account, id, to_board_id, ...changes }) =>
    Effect.gen(function* updating() {
      yield* note({ list_id: id });
      if (to_board_id !== undefined) {
        yield* new AsksFirst({
          function_id: moveList.id,
          id,
          reason: "other_board",
        });
      }
      return yield* sendChange(account, id, changes);
    })
);

export const moveListLive = implement(
  moveList,
  ({
    account,
    board_name,
    id,
    name_now,
    pos,
    to_board_id,
    to_board_name,
    to_public_board,
    to_workspace_board,
  }) =>
    Effect.gen(function* moving() {
      yield* requirePersonApproval(moveList);
      yield* note({ list_id: id });
      yield* isList({ account, board_name, id, name: name_now });
      const target = yield* isBoard({
        account,
        id: to_board_id,
        name: to_board_name,
      });
      yield* isSeenBy(account, target.id, {
        to_public_board,
        to_workspace_board,
      });
      return yield* sendChange(account, id, { idBoard: target.id, pos });
    })
);

export const describeMoveListLive = implementDescription(
  describeMoveList,
  ({
    account,
    board_name,
    id,
    name_now,
    pos,
    to_board_id,
    to_board_name,
    to_public_board,
    to_workspace_board,
  }: typeof moveList.input.Type) =>
    `Move the Trello list ${quoted(name_now)} (${id}) of the board ${quoted(board_name)}, as ${asAccount(account)}, with its cards to the board ${quoted(to_board_name)} (${to_board_id})${placed(pos)}, ${seenThere({ to_public_board, to_workspace_board }, "its cards")}`
);

export const listChangesLive = [
  createListLive,
  updateListLive,
  moveListLive,
  describeMoveListLive,
] as const;
