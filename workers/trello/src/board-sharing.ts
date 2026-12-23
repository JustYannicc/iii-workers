// What lets others see a board, or see it again: opening one up, bringing one back and moving one to
// another Workspace. Each waits for the person's approval, then checks the board is the one they read
// about.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { asAccount, isBoard, isWorkspace, quoted } from "./approved.ts";
import { sendChange } from "./board-changes.ts";
import {
  describeMoveBoard,
  describeOpenUpBoard,
  describeReopenBoard,
  moveBoard,
  openUpBoard,
  reopenBoard,
} from "./contracts.ts";
import { GuestsAffected, NoWorkspace } from "./failures.ts";
import { note, requireScope, service } from "./service.ts";

const isArray = Schema.is(Schema.Array(Schema.Json));
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const isEmptyList = Schema.is(Schema.Tuple([]));

/**
 * What Trello says of the guests a board would make billable. Its reference gives the request but
 * not what the answer looks like, so only an empty list, or an object that holds empty lists and
 * nothing else, counts as none. A list with something in it counts as guests; anything else, a
 * count or a flag beside an empty list too, as an answer that cannot be told.
 */
const guestsIn = (answer: typeof Schema.Json.Type) => {
  const parts = isObject(answer) ? Object.values(answer) : [answer];
  if (parts.length > 0 && parts.every((part) => isEmptyList(part))) {
    return "none";
  }
  return parts.some((part) => isArray(part) && part.length > 0)
    ? "guests_found"
    : "cannot_tell";
};

/** Fails with GuestsAffected unless the board can go into the Workspace, or come back in it, without touching a guest. */
const withoutGuests = Effect.fnUntraced(function* withoutGuests(
  account: string | undefined,
  board: string,
  workspace: string
) {
  const guests = yield* service
    .send({
      account,
      method: "GET",
      params: { board, workspace },
      path: "/1/organizations/{workspace}/newBillableGuests/{board}",
    })
    .pipe(service.as(Schema.Json), Effect.map(guestsIn));
  yield* note({ guests });
  if (guests !== "none") {
    yield* new GuestsAffected({ board_id: board, reason: guests });
  }
});

export const openUpBoardLive = implement(
  openUpBoard,
  ({ account, board_id, board_name, visibility }) =>
    Effect.gen(function* opening() {
      yield* requirePersonApproval(openUpBoard);
      yield* note({ board_id });
      const { idOrganization } = yield* isBoard({
        account,
        id: board_id,
        name: board_name,
      });
      if (idOrganization === null && visibility === "org") {
        yield* new NoWorkspace({ board_id });
      }
      return yield* sendChange(account, board_id, { visibility });
    })
);

export const reopenBoardLive = implement(
  reopenBoard,
  ({ account, board_id, board_name }) =>
    Effect.gen(function* reopening() {
      yield* requirePersonApproval(reopenBoard);
      yield* note({ board_id });
      const { id, idOrganization } = yield* isBoard({
        account,
        id: board_id,
        name: board_name,
      });
      if (idOrganization !== null) {
        yield* requireScope(account, "read:organization:trello");
        yield* withoutGuests(account, id, idOrganization);
      }
      return yield* sendChange(account, board_id, { closed: false });
    })
);

export const moveBoardLive = implement(
  moveBoard,
  ({ account, board_id, board_name, workspace_id, workspace_name }) =>
    Effect.gen(function* moving() {
      yield* requirePersonApproval(moveBoard);
      yield* note({ board_id });
      yield* requireScope(account, "read:organization:trello");
      const { id } = yield* isBoard({
        account,
        id: board_id,
        name: board_name,
      });
      const idOrganization = yield* isWorkspace({
        account,
        id: workspace_id,
        name: workspace_name,
      });
      yield* withoutGuests(account, id, idOrganization);
      return yield* sendChange(account, board_id, { idOrganization });
    })
);

/** The board a call names, as the person reads it. */
const named = ({
  account,
  board_id,
  board_name,
}: typeof reopenBoard.input.Type) =>
  `the Trello board ${quoted(board_name)} (${board_id}), as ${asAccount(account)}`;

const SEEN_BY = {
  org: "its whole Workspace: everyone in the Workspace, not only the board's members",
  public: "ANYONE on the internet",
} as const;

export const describeOpenUpBoardLive = implementDescription(
  describeOpenUpBoard,
  ({ visibility, ...board }: typeof openUpBoard.input.Type) =>
    `Show ${named(board)}, with all its cards, to ${SEEN_BY[visibility]}`
);

const GUESTS =
  "This can make guests of the board cost the Workspace money, or take them off the board: it is done only if Trello says it touches none";

export const describeReopenBoardLive = implementDescription(
  describeReopenBoard,
  (board: typeof reopenBoard.input.Type) =>
    `Bring back ${named(board)}, for everyone who could see it. ${GUESTS}`
);

export const describeMoveBoardLive = implementDescription(
  describeMoveBoard,
  ({ workspace_id, workspace_name, ...board }: typeof moveBoard.input.Type) =>
    `Move ${named(board)}, to the Workspace ${quoted(workspace_name)} (${workspace_id}); if its whole Workspace sees it, everyone in that one then does. ${GUESTS}`
);

export const boardSharingLive = [
  openUpBoardLive,
  reopenBoardLive,
  moveBoardLive,
  describeOpenUpBoardLive,
  describeReopenBoardLive,
  describeMoveBoardLive,
] as const;
