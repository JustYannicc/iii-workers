// Boards made, changed and deleted, who is on one, and the Workspaces they live in. A board is
// often shared and its Workspace sees it come and go, so every change runs only on the person's
// approval of exactly that call (`onBehalf: "sends"`).
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import {
  AlreadyOnBoard,
  ChangeFailure,
  GuestsAffected,
  NoWorkspace,
  SendFailure,
} from "./failures.ts";
import {
  account,
  ASKS,
  Done,
  Failure,
  LATER_RIGHT,
  nameNow,
  onBoard,
  optional,
} from "./fields.ts";
import { Board, By } from "./shapes.ts";

const MOST_TEXT = 16_384;

/** Reading a Workspace's name takes a right connect did not ask for from the start. */
const NAMING_WORKSPACE =
  "To name a Workspace, an account connected before that right was asked for has to sign in again: SignInRequired carries the link.";

/** A board as Trello answers a change to one: without when it was last used. */
const { dateLastActivity: _lastUsed, ...kept } = Board.fields;
export const ChangedBoard = Schema.Struct(kept);

const Visibility = Schema.Literals(["private", "org", "public"]);

const boardName = Schema.NonEmptyString.check(Schema.isMaxLength(MOST_TEXT));

const inWorkspace = {
  workspace_id: optional(
    Id,
    "The Workspace it goes in, from trello::workspaces::list. Give workspace_name with it."
  ),
  workspace_name: Schema.optionalKey(nameNow("Workspace")),
};

/** A Workspace is named with its id, so the person reads which one it is. */
const bothOrNeither = <
  A extends {
    readonly workspace_id?: string;
    readonly workspace_name?: string;
  },
>() =>
  Schema.makeFilter(({ workspace_id, workspace_name }: A) =>
    (workspace_id === undefined) === (workspace_name === undefined)
      ? true
      : "give workspace_id and workspace_name together"
  );

export const createBoard = defineFunction({
  approvalDescribe: describeId({ id: "trello::boards::create" }),
  description: `Makes a Trello board, seen by its members alone unless visibility says otherwise. Without a Workspace Trello picks one. Its Workspace can hear of it, so it runs only after the person approves exactly this call. ${NAMING_WORKSPACE}`,
  error: ChangeFailure,
  id: "trello::boards::create",
  input: Schema.Struct({
    account,
    default_lists: optional(
      Schema.Boolean,
      "Whether it starts with To Do, Doing and Done; it does unless given false."
    ),
    desc: optional(Schema.String, "What the board is for."),
    name: boardName,
    visibility: optional(
      Visibility,
      "Who sees it: private (its members, unless given), org (its whole Workspace), or public (anyone on the internet)."
    ),
    ...inWorkspace,
  }).check(
    bothOrNeither(),
    Schema.makeFilter(({ visibility, workspace_id }) =>
      visibility === "org" && workspace_id === undefined
        ? "a board its whole Workspace sees needs workspace_id and workspace_name"
        : true
    )
  ),
  onBehalf: "sends",
  output: ChangedBoard,
});

export const updateBoard = defineFunction({
  approvalDescribe: describeId({ id: "trello::boards::update" }),
  description: `Renames a Trello board, changes its description, archives it (closed: true) or brings it back, changes who sees it, or moves it to another Workspace; fields left out stay. Bringing a board back or moving it can make its guests billable in the Workspace, or take them off the board, so it fails with GuestsAffected, changing nothing, unless Trello says there are none. ${ASKS} ${NAMING_WORKSPACE}`,
  error: Schema.Union([ChangeFailure, GuestsAffected, NoWorkspace]),
  id: "trello::boards::update",
  input: Schema.Struct({
    ...onBoard,
    closed: optional(
      Schema.Boolean,
      "true archives the board, false brings it back."
    ),
    desc: optional(Schema.String, "The new description."),
    name: optional(boardName, "The board's new name."),
    visibility: optional(
      Visibility,
      "Who sees it from now on: private (its members), org (its whole Workspace), or public (anyone on the internet)."
    ),
    ...inWorkspace,
  }).check(
    bothOrNeither(),
    Schema.makeFilter(({ closed, desc, name, visibility, workspace_id }) =>
      [closed, desc, name, visibility, workspace_id].some(
        (value) => value !== undefined
      )
        ? true
        : "give at least one of name, desc, closed, visibility and workspace_id"
    )
  ),
  onBehalf: "sends",
  output: ChangedBoard,
});

export const deleteBoard = defineFunction({
  approvalDescribe: describeId({ id: "trello::boards::delete" }),
  description: `Deletes a Trello board for good, with its lists and cards, for everyone on it. It runs only after the person approves exactly this call. ${LATER_RIGHT} To put a board away, archive it with trello::boards::update.`,
  error: SendFailure,
  id: "trello::boards::delete",
  input: Schema.Struct(onBoard),
  onBehalf: "sends",
  output: Done,
});

/** A username, which the person can read; Trello would also take an id, or me for the account. */
const Username = Id.check(
  Schema.makeFilter((username: string) =>
    username.toLowerCase() === "me"
      ? "give the person's username, not me"
      : true
  )
);

const Role = Schema.Literals(["admin", "normal", "observer"]);

export const listBoardMembers = defineFunction({
  description:
    "Lists who is on a Trello board and as what: admin, normal member or observer.",
  error: Failure,
  id: "trello::board-members::list",
  input: Schema.Struct({
    account,
    board_id: onBoard.board_id,
  }),
  output: Schema.Struct({
    members: Schema.Array(
      Schema.Struct({
        ...By.fields,
        memberType: Schema.String.annotate({
          description: "admin, normal or observer.",
        }),
        unconfirmed: Schema.Boolean.annotate({
          description: "true while the invitation has not been taken up.",
        }),
      })
    ),
  }),
  readOnly: true,
});

export const invite = defineFunction({
  approvalDescribe: describeId({ id: "trello::board-members::invite" }),
  description: `Invites someone to a Trello board, by email or by their Trello username: they are told, and can see the whole board. By username, someone who is on the board already is refused with AlreadyOnBoard; by email Trello gives no way to tell beforehand, so theirs would change to the role given. It runs only after the person approves exactly this call. ${LATER_RIGHT}`,
  error: Schema.Union([ChangeFailure, AlreadyOnBoard]),
  id: "trello::board-members::invite",
  input: Schema.Struct({
    ...onBoard,
    email: optional(
      Schema.String.check(Schema.isPattern(/^[^\s@]+@[^\s@]+$/u)),
      "Who to invite, by email address. Give this or username."
    ),
    role: optional(
      Role,
      "What they may do: normal (change cards, unless given), observer (look and comment) or admin (everything, other members included)."
    ),
    username: optional(
      Username,
      "Who to invite, by Trello username, never an id. Give this or email."
    ),
  }).check(
    Schema.makeFilter(({ email, username }) =>
      (email === undefined) === (username === undefined)
        ? "give exactly one of email and username"
        : true
    )
  ),
  onBehalf: "sends",
  output: Schema.Struct({
    board_id: Id,
    listed: Schema.NullOr(Schema.Boolean).annotate({
      description:
        "Whether Trello now lists someone new on the board. false for an email of someone who was on it already, or whom Trello lists only later; null when the board could not be read afterwards, so their role was not checked.",
    }),
    role: Role,
    sent: Schema.Literal(true).annotate({
      description:
        "The invitation went out. Do not send it again, whatever listed says.",
    }),
  }),
});

export const removeBoardMember = defineFunction({
  approvalDescribe: describeId({ id: "trello::board-members::remove" }),
  description: `Takes someone off a Trello board, by their Trello username: a private board closes to them. It runs only after the person approves exactly this call. ${LATER_RIGHT}`,
  error: SendFailure,
  id: "trello::board-members::remove",
  input: Schema.Struct({
    ...onBoard,
    username: Username.annotate({
      description:
        "Who, by the username trello::board-members::list gives, never an id.",
    }),
  }),
  onBehalf: "sends",
  output: Schema.Struct({ board_id: Id, username: Id }),
});

export const listWorkspaces = defineFunction({
  description: `Lists the Workspaces the connected Trello account is in: where a board can go. ${LATER_RIGHT}`,
  error: Failure,
  id: "trello::workspaces::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    workspaces: Schema.Array(
      Schema.Struct({
        displayName: Schema.String.annotate({
          description: "What people call it, and what workspace_name takes.",
        }),
        id: Id,
        url: Schema.String,
      })
    ),
  }),
  readOnly: true,
});

/** What the person approving each reads; approval-gate calls them. They change nothing. */
export const describeCreateBoard = describeContract(createBoard);
export const describeUpdateBoard = describeContract(updateBoard);
export const describeDeleteBoard = describeContract(deleteBoard);
export const describeInvite = describeContract(invite);
export const describeRemoveBoardMember = describeContract(removeBoardMember);
