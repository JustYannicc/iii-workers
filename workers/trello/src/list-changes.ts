// Lists added, renamed, archived and moved, each once the person approved it and the list or
// board is the one they read about.
import { given } from "connect/service";
import { Effect } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { asAccount, isBoard, isList, listing, quoted } from "./approved.ts";
import {
  createList,
  describeCreateList,
  describeUpdateList,
  List,
  updateList,
} from "./contracts.ts";
import { note, service } from "./service.ts";

export const createListLive = implement(
  createList,
  ({ account, board_id, board_name, name, pos }) =>
    Effect.gen(function* creating() {
      yield* requirePersonApproval(createList);
      yield* note({ board_id });
      const idBoard = yield* isBoard({
        account,
        id: board_id,
        name: board_name,
      });
      const made = yield* service
        .send({
          account,
          body: given({ idBoard, name, pos }),
          method: "POST",
          path: "/1/lists",
        })
        .pipe(service.as(List));
      yield* note({ list_id: made.id });
      return made;
    })
);

export const updateListLive = implement(
  updateList,
  ({ account, closed, id, name, name_now, pos, to_board_id, to_board_name }) =>
    Effect.gen(function* updating() {
      yield* requirePersonApproval(updateList);
      yield* note({ list_id: id });
      yield* isList({ account, id, name: name_now });
      // The contract lets through both or neither.
      const idBoard =
        to_board_id === undefined || to_board_name === undefined
          ? undefined
          : yield* isBoard({ account, id: to_board_id, name: to_board_name });
      return yield* service
        .send({
          account,
          body: given({ closed, idBoard, name, pos }),
          method: "PUT",
          params: { list: id },
          path: "/1/lists/{list}",
        })
        .pipe(service.as(List));
    })
);

export const describeCreateListLive = implementDescription(
  describeCreateList,
  ({ account, board_id, board_name, name }: typeof createList.input.Type) =>
    `Add the list ${quoted(name)} to the Trello board ${quoted(board_name)} (${board_id}), as ${asAccount(account)}`
);

export const describeUpdateListLive = implementDescription(
  describeUpdateList,
  ({
    account,
    closed,
    id,
    name,
    name_now,
    pos,
    to_board_name,
  }: typeof updateList.input.Type) =>
    `Change the Trello list ${quoted(name_now)} (${id}), as ${asAccount(account)}, for everyone on the board: ${listing(
      closed !== undefined &&
        (closed ? "archive it with its cards" : "bring it back"),
      name !== undefined && `rename it to ${quoted(name)}`,
      to_board_name !== undefined &&
        `move it with its cards to the board ${quoted(to_board_name)}`,
      pos !== undefined && `put it ${pos === "top" ? "first" : "last"}`
    )}`
);

export const listChangesLive = [
  createListLive,
  updateListLive,
  describeCreateListLive,
  describeUpdateListLive,
] as const;
