// Boards made, changed and deleted, and the Workspaces they live in. A change looks first whether
// it shows anyone something new; a deletion waits for the approval, then checks the board is the
// one they read about.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { asAccount, asAsked, isBoard, quoted, seenByNow } from "./approved.ts";
import { AsksFirst } from "./asks-first.ts";
import {
  ChangedBoard,
  createBoard,
  deleteBoard,
  describeDeleteBoard,
  listWorkspaces,
  moveBoard,
  openUpBoard,
  reopenBoard,
  updateBoard,
} from "./contracts.ts";
import { note, requireScope, service } from "./service.ts";

export const createBoardLive = implement(
  createBoard,
  ({ account, default_lists, desc, name, visibility, workspace_id }) =>
    Effect.gen(function* creating() {
      if (visibility !== undefined && visibility !== "private") {
        yield* new AsksFirst({
          function_id: openUpBoard.id,
          reason: "opens_up",
        });
      }
      const made = yield* service
        .send({
          account,
          body: given({
            defaultLists: default_lists,
            desc,
            idOrganization: workspace_id,
            name,
            prefs_permissionLevel: "private",
          }),
          method: "POST",
          path: "/1/boards/",
        })
        .pipe(service.as(ChangedBoard));
      yield* note({ board_id: made.id });
      yield* asAsked(
        "board",
        made.id,
        {
          description: [desc, made.desc],
          name: [name, made.name],
          visibility: ["private", made.prefs?.permissionLevel],
          workspace: [workspace_id, made.idOrganization],
        },
        "made"
      );
      return made;
    })
);

/** What a board is changed to, each under Trello's name for it. */
interface Changes {
  readonly closed?: boolean | undefined;
  readonly desc?: string | undefined;
  readonly idOrganization?: string | undefined;
  readonly name?: string | undefined;
  readonly visibility?: "private" | "org" | "public" | undefined;
}

/** Sends what changes and holds Trello's answer to it. */
export const sendChange = Effect.fnUntraced(function* sendChange(
  account: string | undefined,
  board_id: string,
  { visibility, ...changes }: Changes
) {
  const changed = yield* service
    .send({
      account,
      body: given(changes),
      method: "PUT",
      params: { board: board_id },
      path: "/1/boards/{board}",
      query: { "prefs/permissionLevel": visibility },
    })
    .pipe(service.as(ChangedBoard));
  yield* asAsked("board", board_id, {
    closed: [changes.closed, changed.closed],
    description: [changes.desc, changed.desc],
    name: [changes.name, changed.name],
    visibility: [visibility, changed.prefs?.permissionLevel],
    workspace: [changes.idOrganization, changed.idOrganization],
  });
  return changed;
});

/** Whether the board shows nobody anything new once it is seen so; private never does. */
const showsNobodyNew = Effect.fnUntraced(function* showsNobodyNew(
  account: string | undefined,
  board: string,
  visibility: "private" | "org" | "public"
) {
  if (visibility === "private") {
    return true;
  }
  const level = yield* seenByNow(account, board);
  return level === "public" || level === visibility;
});

export const updateBoardLive = implement(
  updateBoard,
  ({ account, board_id, workspace_id, ...changes }) =>
    Effect.gen(function* updating() {
      yield* note({ board_id });
      const { closed, visibility } = changes;
      const asksFirst = (function_id: string, reason: AsksFirst["reason"]) =>
        new AsksFirst({ function_id, id: board_id, reason });
      if (workspace_id !== undefined) {
        yield* asksFirst(moveBoard.id, "moves_workspace");
      }
      if (closed === false) {
        yield* asksFirst(reopenBoard.id, "reopens");
      }
      if (
        visibility !== undefined &&
        !(yield* showsNobodyNew(account, board_id, visibility))
      ) {
        yield* asksFirst(openUpBoard.id, "opens_up");
      }
      return yield* sendChange(account, board_id, changes);
    })
);

export const deleteBoardLive = implement(
  deleteBoard,
  ({ account, board_id, board_name }) =>
    Effect.gen(function* deleting() {
      yield* requirePersonApproval(deleteBoard);
      yield* note({ board_id });
      yield* requireScope(account, "read:organization:trello");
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
  requireScope(account, "read:organization:trello").pipe(
    Effect.andThen(
      service.send({
        account,
        method: "GET",
        path: "/1/members/me/organizations",
        query: { fields: "displayName,url" },
      })
    ),
    service.as(Schema.Array(Workspace)),
    Effect.map((workspaces) => ({ workspaces }))
  )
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
  describeDeleteBoardLive,
] as const;
