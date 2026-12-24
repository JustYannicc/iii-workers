// Boards made, changed and deleted, and the Workspaces they live in. A change looks first whether
// it changes who sees the board, or takes it from others; a deletion waits for the approval, then
// checks the board is the one they read about.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { asAsked, handedBack, isBoard, wordsBefore } from "./approved.ts";
import type { Before } from "./approved.ts";
import { AsksFirst } from "./asks-first.ts";
import {
  archiveSharedBoard,
  ChangedBoard,
  createBoard,
  deleteBoard,
  describeDeleteBoard,
  listWorkspaces,
  moveBoard,
  reopenBoard,
  setBoardVisibility,
  updateBoard,
} from "./contracts.ts";
import { note, requireScope, service } from "./service.ts";
import { isAloneOn } from "./who.ts";
import { fitted, quoted } from "./words.ts";

export const createBoardLive = implement(
  createBoard,
  ({ account, default_lists, desc, name, visibility, workspace_id }) =>
    Effect.gen(function* creating() {
      if (visibility !== undefined && visibility !== "private") {
        return yield* new AsksFirst({
          function_id: setBoardVisibility.id,
          reason: "other_audience",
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
  { visibility, ...changes }: Changes,
  before: Before = {}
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
  return yield* handedBack("board", board_id, changed, before, {
    closed: [changes.closed, changed.closed],
    description: [changes.desc, changed.desc],
    name: [changes.name, changed.name],
    visibility: [visibility, changed.prefs?.permissionLevel],
    workspace: [changes.idOrganization, changed.idOrganization],
  });
});

/** The words on a board. */
const wordsOf = (account: string | undefined, board: string) =>
  service
    .send({
      account,
      method: "GET",
      params: { board },
      path: "/1/boards/{board}",
      query: { fields: "desc,name" },
    })
    .pipe(
      service.as(Schema.Struct({ desc: Schema.String, name: Schema.String }))
    );

/** How Trello answers for an id that is no board; any other refusal leaves open who sees it. */
const NO_BOARD = new Set([400, 404]);

/**
 * Whether the person alone sees the board. When Trello refuses to say who does, or its answer cannot
 * be read, that counts as others too; that there is no such board is said as it is.
 */
const isTheirsAlone = (account: string | undefined, board: string) =>
  isAloneOn(account, board).pipe(
    Effect.catchTag(
      ["AnswerTooLarge", "ServiceRefused", "UnexpectedAnswer"],
      (failure) =>
        failure._tag === "ServiceRefused" && NO_BOARD.has(failure.status)
          ? Effect.fail(failure)
          : note({ board_unread: failure._tag }).pipe(Effect.as(false))
    )
  );

export const updateBoardLive = implement(
  updateBoard,
  ({ account, board_id, visibility, workspace_id, ...changes }) =>
    Effect.gen(function* updating() {
      yield* note({ board_id });
      const asksFirst = (function_id: string, reason: AsksFirst["reason"]) =>
        new AsksFirst({ function_id, id: board_id, reason });
      if (workspace_id !== undefined) {
        return yield* asksFirst(moveBoard.id, "moves_workspace");
      }
      if (visibility !== undefined) {
        return yield* asksFirst(setBoardVisibility.id, "other_audience");
      }
      // Archiving one takes it from whoever sees it, and bringing it back gives it to them again.
      if (
        changes.closed !== undefined &&
        !(yield* isTheirsAlone(account, board_id))
      ) {
        return yield* changes.closed
          ? asksFirst(archiveSharedBoard.id, "archives_shared")
          : asksFirst(reopenBoard.id, "reopens");
      }
      const before = yield* wordsBefore(
        changes,
        ["desc", "name"],
        wordsOf(account, board_id)
      );
      return yield* sendChange(account, board_id, changes, before);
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
    fitted(
      (most) =>
        `Delete the Trello board ${quoted(board_name, most)} for good, with all its lists and cards, for everyone on it`,
      account,
      board_id
    )
);

export const boardChangesLive = [
  createBoardLive,
  updateBoardLive,
  deleteBoardLive,
  listWorkspacesLive,
  describeDeleteBoardLive,
] as const;
