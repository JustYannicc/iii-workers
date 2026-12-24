// What changes who sees a board: setting it, archiving one others see, bringing one back and moving
// one to another Workspace. Each waits for the person's approval, then checks the board is the one
// they read about.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { heldTo, isBoard, isSeenBy, isWorkspace } from "./approved.ts";
import { sendChange } from "./board-changes.ts";
import {
  archiveSharedBoard,
  describeArchiveSharedBoard,
  describeMoveBoard,
  describeReopenBoard,
  describeSetBoardVisibility,
  moveBoard,
  reopenBoard,
  setBoardVisibility,
} from "./contracts.ts";
import { GuestsAffected } from "./failures.ts";
import { archiveLine, orRefused } from "./lines.ts";
import { note, requireScope, service } from "./service.ts";
import type { Seen } from "./visibility.ts";
import { fitted, quoted } from "./words.ts";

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
    return yield* new GuestsAffected({ board_id: board, reason: guests });
  }
});

export const setBoardVisibilityLive = implement(
  setBoardVisibility,
  ({
    account,
    board_id,
    board_name,
    visibility,
    visibility_now,
    workspace_name,
  }) =>
    Effect.gen(function* setting() {
      yield* requirePersonApproval(setBoardVisibility);
      yield* note({ board_id });
      if (workspace_name !== null) {
        yield* requireScope(account, "read:organization:trello");
      }
      const { idOrganization } = yield* isBoard({
        account,
        id: board_id,
        name: board_name,
      });
      yield* heldTo(
        "workspace",
        board_id,
        (idOrganization === null) === (workspace_name === null)
      );
      if (idOrganization !== null && workspace_name !== null) {
        yield* isWorkspace({
          account,
          id: idOrganization,
          name: workspace_name,
        });
      }
      yield* isSeenBy(account, board_id, visibility_now);
      return yield* sendChange(account, board_id, { visibility });
    })
);

export const archiveSharedBoardLive = implement(
  archiveSharedBoard,
  ({ account, board_id, board_name, visibility_now }) =>
    Effect.gen(function* archiving() {
      yield* requirePersonApproval(archiveSharedBoard);
      yield* note({ board_id });
      yield* isBoard({ account, id: board_id, name: board_name });
      yield* isSeenBy(account, board_id, visibility_now);
      return yield* sendChange(account, board_id, { closed: true });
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
  ({
    account,
    board_id,
    board_name,
    visibility_now,
    workspace_id,
    workspace_name,
  }) =>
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
      yield* isSeenBy(account, board_id, visibility_now);
      yield* withoutGuests(account, id, idOrganization);
      return yield* sendChange(account, board_id, { idOrganization });
    })
);

/** Who can see the board afterwards. */
const nowSeen = {
  org: (board: string, workspace: string) =>
    `Let everyone in the Workspace ${workspace} see ${board}, and join and change it unless its settings forbid that`,
  private: (board: string, workspace: string) =>
    `Show ${board} to its members alone${workspace === "" ? "" : ", and to the admins of a paid Workspace"}`,
  public: (board: string, workspace: string) =>
    `Show ${board} and files to ANYONE on the internet; whoever uses Trello may comment and vote on it${workspace === "" ? "" : `, everyone in the Workspace ${workspace} may join and change it`}`,
} as const;

/** Who no longer can: whoever saw it and is not among those who do then. */
const noLonger = (now: Seen, then: Seen, workspace: string | undefined) => {
  if (now === "private" || then === "public") {
    return "";
  }
  const rest =
    workspace === undefined ? "" : `the rest of the Workspace ${workspace}`;
  if (now === "org") {
    return `; ${rest} no longer can`;
  }
  return then === "org" || rest === ""
    ? "; others on the internet no longer can"
    : `; others on the internet and ${rest} no longer can`;
};

export const describeSetBoardVisibilityLive = implementDescription(
  describeSetBoardVisibility,
  ({
    account,
    board_id,
    board_name,
    visibility,
    visibility_now,
    workspace_name,
  }: typeof setBoardVisibility.input.Type) =>
    fitted(
      (most) => {
        const workspace =
          workspace_name === null ? undefined : quoted(workspace_name, most);
        const board = `the Trello board ${quoted(board_name, most)} with all its cards`;
        return `${nowSeen[visibility](board, workspace ?? "")}${noLonger(visibility_now, visibility, workspace)}`;
      },
      account,
      board_id
    )
);

export const describeArchiveSharedBoardLive = implementDescription(
  describeArchiveSharedBoard,
  orRefused(archiveLine, "Too long a name")
);

// Whoever is on it alone counts among a free Workspace's 10 people again, and above that every board
// there can only be looked at (`workspace-user-limit`); guests: `multi-board-guests`.
const GUESTS =
  "Refused if a guest costs money or is shut out; a free Workspace over 10 people is view-only";

export const describeReopenBoardLive = implementDescription(
  describeReopenBoard,
  ({ account, board_id, board_name }: typeof reopenBoard.input.Type) =>
    fitted(
      (most) =>
        `Bring back the Trello board ${quoted(board_name, most)}, for everyone who could see it. ${GUESTS}`,
      account,
      board_id
    )
);

/** Who sees a board in the Workspace it moves to. */
const thenSeen = {
  org: "everyone there sees and may change it, here only its members",
  private: "its members see it, and paid Workspace admins there, not here",
  public: "ANYONE on the internet sees it, everyone there may change it",
} as const;

export const describeMoveBoardLive = implementDescription(
  describeMoveBoard,
  ({
    account,
    board_id,
    board_name,
    visibility_now,
    workspace_name,
  }: typeof moveBoard.input.Type) =>
    fitted(
      (most) =>
        `Move Trello board ${quoted(board_name, most)} to Workspace ${quoted(workspace_name, most)}: ${thenSeen[visibility_now]}. ${GUESTS}`,
      account,
      board_id
    )
);

export const boardSharingLive = [
  setBoardVisibilityLive,
  archiveSharedBoardLive,
  reopenBoardLive,
  moveBoardLive,
  describeSetBoardVisibilityLive,
  describeArchiveSharedBoardLive,
  describeReopenBoardLive,
  describeMoveBoardLive,
] as const;
