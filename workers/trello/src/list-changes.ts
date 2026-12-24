// Lists added, renamed, archived and moved. A move to another board waits for the person's
// approval, then checks the list and the board are the ones they read about.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  asAsked,
  handedBack,
  isBoard,
  isList,
  isSeenBy,
  placed,
  readBoard,
  wordsBefore,
} from "./approved.ts";
import type { Before } from "./approved.ts";
import { AsksFirst } from "./asks-first.ts";
import {
  createList,
  describeMoveList,
  List,
  moveList,
  updateList,
} from "./contracts.ts";
import { note, service } from "./service.ts";
import { seenAs, seenBy } from "./visibility.ts";
import { fitted, quoted } from "./words.ts";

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
  },
  before: Before = {}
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
  return yield* handedBack("list", id, changed, before, {
    board: [changes.idBoard, changed.idBoard],
    closed: [changes.closed, changed.closed],
    name: [changes.name, changed.name],
  });
});

export const updateListLive = implement(
  updateList,
  ({ account, id, to_board_id, ...changes }) =>
    Effect.gen(function* updating() {
      yield* note({ list_id: id });
      if (to_board_id !== undefined) {
        return yield* new AsksFirst({
          function_id: moveList.id,
          id,
          reason: "other_board",
        });
      }
      const before = yield* wordsBefore(
        changes,
        ["name"],
        service
          .send({
            account,
            method: "GET",
            params: { list: id },
            path: "/1/lists/{list}",
            query: { fields: "name" },
          })
          .pipe(service.as(Schema.Struct({ name: Schema.String })))
      );
      return yield* sendChange(account, id, changes, before);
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
      yield* isSeenBy(
        account,
        target.id,
        seenBy({ to_public_board, to_workspace_board })
      );
      return yield* sendChange(account, id, { idBoard: target.id, pos });
    })
);

// What a move to another board leaves behind: `moving-cards-or-lists`.
export const describeMoveListLive = implementDescription(
  describeMoveList,
  ({
    account,
    board_name,
    id,
    name_now,
    pos,
    to_board_name,
    ...to
  }: typeof moveList.input.Type) =>
    fitted(
      (most) =>
        `Move Trello list ${quoted(name_now, most)} with its cards, board ${quoted(board_name, most)}, to board ${quoted(to_board_name, most)}${placed(pos)}: ${seenAs(seenBy(to), "them")}, off the old board. Lost: the cards' history, members not there`,
      account,
      id
    )
);

export const listChangesLive = [
  createListLive,
  updateListLive,
  moveListLive,
  describeMoveListLive,
] as const;
