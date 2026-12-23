// Boards made, changed and deleted, each once the person approved it and the board is the one they
// read about, and the Workspaces they live in.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  asAccount,
  asAsked,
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
import { GuestsAffected, NoWorkspace } from "./failures.ts";
import { note, requireScope, service } from "./service.ts";

/** Checks the Workspace a call names, if it names one: the contract lets through both or neither. */
const inWorkspace = Effect.fnUntraced(function* inWorkspace(
  account: string | undefined,
  id: string | undefined,
  name: string | undefined
) {
  if (id === undefined || name === undefined) {
    return id;
  }
  yield* requireScope(account, "read:organization:trello");
  return yield* isWorkspace({ account, id, name });
});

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
  yield* requireScope(account, "read:organization:trello");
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
      yield* asAsked(
        "board",
        made.id,
        {
          description: [desc, made.desc],
          name: [name, made.name],
          visibility: [visibility ?? "private", made.prefs?.permissionLevel],
          workspace: [idOrganization, made.idOrganization],
        },
        "made"
      );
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
      const board = yield* isBoard({
        account,
        id: board_id,
        name: board_name,
      });
      const idOrganization = yield* inWorkspace(
        account,
        workspace_id,
        workspace_name
      );
      const workspace = idOrganization ?? board.idOrganization ?? undefined;
      if (workspace === undefined && visibility === "org") {
        return yield* new NoWorkspace({ board_id });
      }
      const comesIn = idOrganization !== undefined || closed === false;
      if (workspace !== undefined && comesIn) {
        yield* withoutGuests(account, board.id, workspace);
      }
      const changed = yield* service
        .send({
          account,
          body: given({ closed, desc, idOrganization, name }),
          method: "PUT",
          params: { board: board_id },
          path: "/1/boards/{board}",
          query: { "prefs/permissionLevel": visibility },
        })
        .pipe(service.as(ChangedBoard));
      yield* asAsked("board", board_id, {
        closed: [closed, changed.closed],
        description: [desc, changed.desc],
        name: [name, changed.name],
        visibility: [visibility, changed.prefs?.permissionLevel],
        workspace: [idOrganization, changed.idOrganization],
      });
      return changed;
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

const SEEN_BY = {
  org: "seen by everyone in its Workspace",
  private: "private: only its members see it",
  public: "public, for anyone on the internet to see",
} as const;

export const describeCreateBoardLive = implementDescription(
  describeCreateBoard,
  ({
    account,
    default_lists = true,
    desc,
    name,
    visibility = "private",
    workspace_name,
  }: typeof createBoard.input.Type) =>
    `Make the Trello board ${quoted(name)}, as ${asAccount(account)}, ${listing(
      SEEN_BY[visibility],
      workspace_name !== undefined &&
        `in the Workspace ${quoted(workspace_name)}`,
      default_lists
        ? "with the lists To Do, Doing and Done"
        : "without any list",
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
    )}${closed === false || workspace_name !== undefined ? ". This can make guests of the board cost the Workspace money, or take them off the board: it is done only if Trello says it touches none" : ""}`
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
