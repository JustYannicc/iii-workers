// Boards made, changed and deleted, each once the person approved it and the board is the one they
// read about, and the Workspaces they live in.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  asAccount,
  isBoard,
  isWorkspace,
  listing,
  quoted,
} from "./approved.ts";
import {
  ChangedBoard,
  createBoard,
  deleteBoard,
  describeCreateBoard,
  describeDeleteBoard,
  describeUpdateBoard,
  listWorkspaces,
  updateBoard,
} from "./contracts.ts";
import { note, service } from "./service.ts";

/** Checks the Workspace a call names, if it names one: the contract lets through both or neither. */
const inWorkspace = (
  account: string | undefined,
  id: string | undefined,
  name: string | undefined
) =>
  id === undefined || name === undefined
    ? Effect.succeed(id)
    : isWorkspace({ account, id, name });

export const createBoardLive = implement(
  createBoard,
  ({
    account,
    default_lists,
    desc,
    name,
    visibility,
    workspace_id,
    workspace_name,
  }) =>
    Effect.gen(function* creating() {
      yield* requirePersonApproval(createBoard);
      const idOrganization = yield* inWorkspace(
        account,
        workspace_id,
        workspace_name
      );
      const made = yield* service
        .send({
          account,
          body: given({
            defaultLists: default_lists,
            desc,
            idOrganization,
            name,
            prefs_permissionLevel: visibility ?? "private",
          }),
          method: "POST",
          path: "/1/boards/",
        })
        .pipe(service.as(ChangedBoard));
      yield* note({ board_id: made.id });
      return made;
    })
);

export const updateBoardLive = implement(
  updateBoard,
  ({
    account,
    board_id,
    board_name,
    closed,
    desc,
    name,
    visibility,
    workspace_id,
    workspace_name,
  }) =>
    Effect.gen(function* updating() {
      yield* requirePersonApproval(updateBoard);
      yield* note({ board_id });
      yield* isBoard({ account, id: board_id, name: board_name });
      const idOrganization = yield* inWorkspace(
        account,
        workspace_id,
        workspace_name
      );
      return yield* service
        .send({
          account,
          body: given({ closed, desc, idOrganization, name }),
          method: "PUT",
          params: { board: board_id },
          path: "/1/boards/{board}",
          query: { "prefs/permissionLevel": visibility },
        })
        .pipe(service.as(ChangedBoard));
    })
);

export const deleteBoardLive = implement(
  deleteBoard,
  ({ account, board_id, board_name }) =>
    Effect.gen(function* deleting() {
      yield* requirePersonApproval(deleteBoard);
      yield* note({ board_id });
      yield* isBoard({ account, id: board_id, name: board_name });
      yield* service.send({
        account,
        method: "DELETE",
        params: { board: board_id },
        path: "/1/boards/{board}",
      });
      return { id: board_id };
    })
);

const Workspace = Schema.Struct({
  displayName: Schema.String,
  id: Schema.String,
  url: Schema.String,
});

export const listWorkspacesLive = implement(listWorkspaces, ({ account }) =>
  service
    .send({
      account,
      method: "GET",
      path: "/1/members/me/organizations",
      query: { fields: "displayName,url" },
    })
    .pipe(
      service.as(Schema.Array(Workspace)),
      Effect.map((workspaces) => ({ workspaces }))
    )
);

const SEEN_BY = {
  org: "seen by its whole Workspace",
  private: "seen by its members",
  public: "public, for anyone on the internet to see",
} as const;

export const describeCreateBoardLive = implementDescription(
  describeCreateBoard,
  ({
    account,
    desc,
    name,
    visibility = "private",
    workspace_name,
  }: typeof createBoard.input.Type) =>
    `Make the Trello board ${quoted(name)}, as ${asAccount(account)}, ${listing(
      SEEN_BY[visibility],
      workspace_name !== undefined &&
        `in the Workspace ${quoted(workspace_name)}`,
      desc !== undefined && `described as ${quoted(desc)}`
    )}`
);

export const describeUpdateBoardLive = implementDescription(
  describeUpdateBoard,
  ({
    account,
    board_id,
    board_name,
    closed,
    desc,
    name,
    visibility,
    workspace_name,
  }: typeof updateBoard.input.Type) =>
    `Change the Trello board ${quoted(board_name)} (${board_id}), as ${asAccount(account)}, for everyone on it: ${listing(
      closed !== undefined && (closed ? "archive it" : "bring it back"),
      name !== undefined && `rename it to ${quoted(name)}`,
      desc !== undefined && `describe it as ${quoted(desc)}`,
      visibility !== undefined && `make it ${SEEN_BY[visibility]}`,
      workspace_name !== undefined &&
        `move it to the Workspace ${quoted(workspace_name)}`
    )}`
);

export const describeDeleteBoardLive = implementDescription(
  describeDeleteBoard,
  ({ account, board_id, board_name }: typeof deleteBoard.input.Type) =>
    `Delete the Trello board ${quoted(board_name)} (${board_id}) for good, as ${asAccount(account)}, with all its lists and cards, for everyone on it`
);

export const boardChangesLive = [
  createBoardLive,
  updateBoardLive,
  deleteBoardLive,
  listWorkspacesLive,
  describeCreateBoardLive,
  describeUpdateBoardLive,
  describeDeleteBoardLive,
] as const;
