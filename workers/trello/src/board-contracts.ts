// Boards made, changed and deleted, who is on one, and the Workspaces they live in. What can be
// taken back and shows nobody anything new runs (`onBehalf: "nobody_else"`). Letting others
// see one or shutting them out, archiving one they see or bringing it back, moving and deleting one
// run only on the person's approval of exactly that call (`onBehalf: "sends"`).
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  refusedBy,
} from "person-approval/contract";
import { takesOnly } from "person-approval/line";

import {
  AlreadyOnBoard,
  ChangeFailure,
  GuestsAffected,
  RunsOrAsks,
  SendFailure,
} from "./failures.ts";
import {
  account,
  ASKS,
  changesSomething,
  Done,
  Failure,
  HANDS_BACK,
  handsBack,
  LATER_RIGHT,
  nameNow,
  onBoard,
  optional,
} from "./fields.ts";
import {
  archiveLine,
  inviteLine,
  removeMemberLine,
  showsWhole,
} from "./lines.ts";
import { Board, By } from "./shapes.ts";
import { Visibility } from "./visibility.ts";

const MOST_TEXT = 16_384;

/** A board as Trello answers a change to one: without when it was last used. */
const { dateLastActivity: _lastUsed, ...kept } = Board.fields;
export const ChangedBoard = Schema.Struct(kept);

const boardName = Schema.NonEmptyString.check(Schema.isMaxLength(MOST_TEXT));

const SET_VISIBILITY = "trello::boards::set-visibility";
const ARCHIVE_SHARED = "trello::boards::archive-shared";
const REOPEN = "trello::boards::reopen";
const MOVE = "trello::boards::move";

export const createBoard = defineFunction({
  description: `Makes a private Trello board with nobody on it but the person; the admins of a paid Workspace can see every board in it all the same. Without a Workspace Trello picks one. Any other visibility fails with AsksFirst, making nothing: make it private, then ${SET_VISIBILITY} opens it once the person approved it.`,
  error: RunsOrAsks,
  id: "trello::boards::create",
  input: takesOnly(
    Schema.Struct({
      account,
      default_lists: optional(
        Schema.Boolean,
        "Whether it starts with To Do, Doing and Done; it does unless given false."
      ),
      desc: optional(Schema.String, "What the board is for."),
      name: boardName,
      visibility: optional(
        Visibility,
        `private, its members alone, which it is unless given. org and public are not taken here: ${SET_VISIBILITY} does that.`
      ),
      workspace_id: optional(
        Schema.String.check(Schema.isPattern(/^[0-9a-f]{24}$/u)),
        "The Workspace it goes in, by its id from trello::workspaces::list."
      ),
    })
  ),
  onBehalf: "nobody_else",
  output: ChangedBoard,
});

export const updateBoard = defineFunction({
  description: `Renames a Trello board, changes its description, or archives it (closed: true) and brings it back (closed: false) when nobody but the person sees it; fields left out stay. ${HANDS_BACK} Archiving one that others are on, invited ones included, or can see, or of which Trello does not say, fails with AsksFirst, changing nothing: ${ARCHIVE_SHARED} does that once the person approved it, and ${REOPEN} brings such a one back. Changing who sees it and moving it fail with AsksFirst, changing nothing: ${SET_VISIBILITY} and ${MOVE} do those, each asking the person.`,
  error: RunsOrAsks,
  id: "trello::boards::update",
  input: takesOnly(
    Schema.Struct({
      account,
      board_id: onBoard.board_id,
      closed: optional(
        Schema.Boolean,
        `true archives the board and false brings it back, when only the person sees it: ${ARCHIVE_SHARED} and ${REOPEN} do so for any other.`
      ),
      desc: optional(Schema.String, "The new description."),
      name: optional(boardName, "The board's new name."),
      visibility: optional(
        Visibility,
        `Not taken here: ${SET_VISIBILITY} sets who sees it.`
      ),
      workspace_id: optional(
        Id,
        `Not taken here: ${MOVE} moves it to another Workspace.`
      ),
    })
  ).check(
    changesSomething("name", "desc", "closed", "visibility", "workspace_id")
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    ...ChangedBoard.fields,
    ...handsBack({
      desc: Schema.optionalKey(Schema.String),
      name: Schema.optionalKey(Schema.String),
    }),
  }),
});

/** What a call says of who sees the board now. */
const visibility_now = Visibility.annotate({
  description:
    "Who sees it now, prefs.permissionLevel of trello::boards::list. The person reads it when approving, and nothing changes when it is otherwise.",
});

export const setBoardVisibility = defineFunction({
  approvalDescribe: describeId({ id: SET_VISIBILITY }),
  description: `Sets who sees a Trello board: its members, its whole Workspace, or anyone on the internet. The Workspace may also join and change a board it sees, unless the board's settings forbid it; on a public one whoever uses Trello may comment and vote, as its settings say, and its files open without an account; its Workspace may still join and change it. ${ASKS} For a board in a Workspace: ${LATER_RIGHT}`,
  error: ChangeFailure,
  id: SET_VISIBILITY,
  input: takesOnly(
    Schema.Struct({
      ...onBoard,
      visibility: Visibility.annotate({
        description:
          "Who sees it from now on: private (its members, and the admins of a paid Workspace), org (its whole Workspace) or public (anyone on the internet).",
      }),
      visibility_now,
      workspace_name: Schema.NullOr(nameNow("board's Workspace")).annotate({
        description:
          "What the board's Workspace is called now, displayName of trello::workspaces::list; null when it is in none. The person reads it when approving, and nothing changes when it is another.",
      }),
    })
  ).check(
    Schema.makeFilter((input) => {
      if (input.visibility === input.visibility_now) {
        return "it is seen so already: give another visibility";
      }
      return input.visibility === "org" && input.workspace_name === null
        ? `a board in no Workspace cannot be seen by one: ${MOVE} puts it in one`
        : true;
    })
  ),
  onBehalf: "sends",
  output: ChangedBoard,
});

/** What it takes, whether or not its line can show the name whole. */
const ArchiveInput = takesOnly(Schema.Struct({ ...onBoard, visibility_now }));

export const archiveSharedBoard = defineFunction({
  approvalDescribe: describeId({ id: ARCHIVE_SHARED }),
  description: `Archives a Trello board others are on or can see: it is hidden and nobody can change it, and Trello tells its other members. Nothing is deleted, and ${REOPEN} brings it back, which asks the person too. ${ASKS} A board only the person sees is archived by trello::boards::update without asking.`,
  error: ChangeFailure,
  id: ARCHIVE_SHARED,
  input: ArchiveInput.check(
    showsWhole(
      archiveLine,
      "the board's name is too long for the person to read whole, so they archive this one in Trello"
    )
  ),
  onBehalf: "sends",
  output: ChangedBoard,
});

/** What bringing a board into a Workspace, or back in it, can do to its guests. */
const GUESTS =
  "It can make the board's guests billable in the Workspace, or take them off the board, so it fails with GuestsAffected, changing nothing, unless Trello says there are none.";

export const reopenBoard = defineFunction({
  approvalDescribe: describeId({ id: REOPEN }),
  description: `Brings an archived Trello board back, for everyone who could see it; Trello lets only its admins do that. Its people then count towards the 10 of a free Workspace again, and above 10 every board there can only be looked at. ${GUESTS} ${ASKS} One only the person sees is brought back by trello::boards::update without asking. ${LATER_RIGHT}`,
  error: Schema.Union([ChangeFailure, GuestsAffected]),
  id: REOPEN,
  input: takesOnly(Schema.Struct(onBoard)),
  onBehalf: "sends",
  output: ChangedBoard,
});

export const moveBoard = defineFunction({
  approvalDescribe: describeId({ id: MOVE }),
  description: `Moves a Trello board to another Workspace the person is in too; Trello lets only its admins do that. Those of its people who are not in that Workspace become guests there, and count towards the 10 of a free Workspace, above which every board there can only be looked at. What the new Workspace's plan lacks, such as custom fields, cannot be used there. ${GUESTS} ${ASKS} ${LATER_RIGHT}`,
  error: Schema.Union([ChangeFailure, GuestsAffected]),
  id: MOVE,
  input: takesOnly(
    Schema.Struct({
      ...onBoard,
      workspace_id: Id.annotate({
        description: "The Workspace it goes to, from trello::workspaces::list.",
      }),
      visibility_now,
      workspace_name: nameNow("Workspace"),
    })
  ),
  onBehalf: "sends",
  output: ChangedBoard,
});

export const deleteBoard = defineFunction({
  approvalDescribe: describeId({ id: "trello::boards::delete" }),
  description: `Deletes a Trello board for good, with its lists and cards, for everyone on it. In Trello itself only an archived board can be deleted, so archive it first if this fails. It runs only after the person approves exactly this call. ${LATER_RIGHT} To put a board away, archive it.`,
  error: SendFailure,
  id: "trello::boards::delete",
  input: takesOnly(Schema.Struct(onBoard)),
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

/** What it takes, whether or not its line can show everyone it names. */
const InviteInput = takesOnly(
  Schema.Struct({
    ...onBoard,
    email: optional(
      Schema.String.check(Schema.isPattern(/^[^\s@]+@[^\s@]+$/u)),
      "Who to invite, by email address. Give this or username."
    ),
    role: optional(
      Role,
      "What they may do: normal (change cards, and add or remove people unless the board leaves that to its admins; unless given), observer (look, and comment where the board allows it; only in a Premium or Enterprise Workspace) or admin (everything, other members included)."
    ),
    username: optional(
      Username,
      "Who to invite, by Trello username, never an id. Give this or email."
    ),
  })
).check(
  Schema.makeFilter(({ email, username }) =>
    (email === undefined) === (username === undefined)
      ? "give exactly one of email and username"
      : true
  )
);

export const invite = defineFunction({
  approvalDescribe: describeId({ id: "trello::board-members::invite" }),
  description: `Invites someone to a Trello board, by email or by their Trello username: they are told, and can see the whole board; an address without a Trello account is mailed an invitation to make one. Trello makes an admin of the Workspace an admin of the board by default. By username, someone who is on the board already is refused with AlreadyOnBoard; by email Trello gives no way to tell beforehand, so theirs would change to the role given. It runs only after the person approves exactly this call. ${LATER_RIGHT}`,
  error: Schema.Union([ChangeFailure, AlreadyOnBoard]),
  id: "trello::board-members::invite",
  input: InviteInput.check(showsWhole(inviteLine)),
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

/** What it takes, whether or not its line can show everyone it names. */
const RemoveInput = takesOnly(
  Schema.Struct({
    ...onBoard,
    username: Username.annotate({
      description:
        "Who, by the username trello::board-members::list gives, never an id.",
    }),
  })
);

export const removeBoardMember = defineFunction({
  approvalDescribe: describeId({ id: "trello::board-members::remove" }),
  description: `Takes someone off a Trello board, by their Trello username, and off every card there; the automations they made there go, their comments stay. A private board closes to them, unless they are an admin of its paid Workspace. It runs only after the person approves exactly this call. ${LATER_RIGHT}`,
  error: SendFailure,
  id: "trello::board-members::remove",
  input: RemoveInput.check(showsWhole(removeMemberLine)),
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
export const describeSetBoardVisibility = describeContract(setBoardVisibility);
export const describeArchiveSharedBoard = describeContract(
  { ...archiveSharedBoard, input: ArchiveInput },
  refusedBy(archiveSharedBoard)
);
export const describeReopenBoard = describeContract(reopenBoard);
export const describeMoveBoard = describeContract(moveBoard);
export const describeDeleteBoard = describeContract(deleteBoard);
export const describeInvite = describeContract(
  { ...invite, input: InviteInput },
  refusedBy(invite)
);
export const describeRemoveBoardMember = describeContract(
  { ...removeBoardMember, input: RemoveInput },
  refusedBy(removeBoardMember)
);
