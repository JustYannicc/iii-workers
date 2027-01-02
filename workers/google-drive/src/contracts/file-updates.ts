// Changing a file but not its content: what runs, and what asks since others are concerned.
import { Schema } from "effect";
import { asking, change } from "google-suite/asking";
import { between, clearest } from "google-suite/words";
import {
  address,
  approvalLine,
  exact,
  line,
  nothing,
  cut,
  shown,
} from "person-approval/line";
import type { Said } from "person-approval/line";

import { FileName, fileOf, isFolder, NamedFolder, onFile } from "./asks.ts";
import { account, Email, Failure, FileId, Id } from "./common.ts";
import { FileDetails } from "./files.ts";

const lock_reason = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "Why it is locked. Of a file that is locked already the reason stays unless another is given.",
  })
);
const locked = Schema.optionalKey(
  Schema.Boolean.annotate({
    description: "Lock the content against edits, or unlock it.",
  })
);
const editors_can_share = Schema.optionalKey(
  Schema.Boolean.annotate({
    description:
      "Editors may change who it is shared with; true by default. Not for files in shared drives, whose restrictions decide it.",
  })
);
const viewers_can_copy = Schema.optionalKey(
  Schema.Boolean.annotate({
    description:
      "Commenters and viewers may download, print and copy it. true also lifts such a limit on its editors.",
  })
);
const aReasonHasALock = Schema.makeFilter(
  (input: { readonly lock_reason?: string; readonly locked?: boolean }) =>
    input.lock_reason === undefined || input.locked === true
      ? undefined
      : "lock_reason goes with locked true: Drive keeps a reason only on a lock."
);

const Kept = Schema.optionalKey(Schema.NullOr(Schema.String));
const KeptFlag = Schema.optionalKey(Schema.NullOr(Schema.Boolean));

/** A file after a change, and how it was before. */
const Changed = Schema.Struct({
  ...FileDetails.fields,
  before: Schema.Struct({
    description: Kept,
    editors_can_copy: KeptFlag,
    editors_can_share: KeptFlag,
    folder_color: Kept,
    lock_owner_only: KeptFlag,
    lock_reason: Kept,
    locked: KeptFlag,
    name: Kept,
    parents: Schema.optionalKey(Schema.Array(Schema.String)),
    starred: KeptFlag,
    trashed: KeptFlag,
    viewers_can_copy: KeptFlag,
  }).annotate({
    description:
      "What this call changed, as it was, to set it back with; null where Drive had or said none. editors_can_copy, which viewers_can_copy true lifts too, and lock_owner_only, a lock only the owner may take off, are set back in Drive itself: google-drive::files::update refuses a change that would lose either.",
  }),
  lock_owner_only: KeptFlag.annotate({
    description:
      "After locking or unlocking it: whether only its owner may take the lock off now, null where Drive does not say. A lock that was the owner's stays so when the file is locked again.",
  }),
  restorable_until: Schema.NullOr(Schema.String).annotate({
    description:
      "For a file just put in the bin: until when it can be taken out again, 30 days, after which Drive deletes it for good. Emptying the bin does that sooner.",
  }),
});

export const updateFile = change({
  title: "Rename, move or change a file",
  callerBound: {
    no: "google-forms alone may put a form in the bin here; everyone else is told its function, which looks who answers it.",
  },
  description:
    "Changes a file of a Google Drive account in ways that can be taken back, and answers how it was in before: renames, describes or stars it, colors a folder, moves it between folders nobody else has, or puts it in the bin and out of it. The bin takes a file only while nobody else has it, it is not published, and the account may take it out again; a folder only while that holds for all in it and no folder or Google file is in it, of which Drive does not say; a form through google-forms::forms::trash. Locking it, and who may share, download, print or copy it, only while nobody else has the file, and no limit on its editors or owner's lock would be lost. The rest is refused: google-drive::files::update-any asks the person. Its content is not touched.",
  error: Failure,
  id: "google-drive::files::update",
  input: Schema.Struct({
    account,
    add_parents: Schema.optionalKey(
      Schema.Array(Id).check(Schema.isMaxLength(1)).annotate({
        description:
          "The folder to move it to; a file is in one folder, so it leaves the one it is in.",
      })
    ),
    description: Schema.optionalKey(Schema.String),
    editors_can_share,
    folder_color: Schema.optionalKey(
      Schema.String.check(Schema.isPattern(/^#[0-9A-Fa-f]{6}$/u)).annotate({
        description: "A folder's color as #RRGGBB; Drive picks its nearest.",
      })
    ),
    id: FileId,
    lock_reason,
    locked,
    name: Schema.optionalKey(Schema.NonEmptyString),
    remove_parents: Schema.optionalKey(
      Schema.Array(Id).annotate({
        description:
          "The folder it is in now; needed only without add_parents, which puts it in My Drive's root.",
      })
    ),
    starred: Schema.optionalKey(Schema.Boolean),
    trashed: Schema.optionalKey(Schema.Boolean),
    viewers_can_copy,
  }).check(aReasonHasALock),
  output: Changed,
});

/** What a move is, by what a call says of it. */
interface Moved {
  readonly account?: string;
  readonly file_name: string;
  readonly from_drive?: string;
  readonly from_folder?: string | null;
  readonly mime_type: string;
  readonly owner_now?: string;
  readonly to_drive?: string | null;
}

const CLEAREST = {
  all: line`with everything in it`,
  into: line`People with the new folder get it, others may lose it`,
  out: line`The old drive's rules end: whoever it was shared with may get it back. People with the new folder get it, others may lose it`,
  owns: line`whose ORGANISATION OWNS IT then`,
  within: line`in shared drive`,
  yours: line`YOU OWN IT then`,
};
/** Ways to say a move, the clearest first: the next one when the names leave no room for it. */
const MOVE_WORDS = [
  CLEAREST,
  { ...CLEAREST, within: line`in` },
  {
    all: line`and all in it`,
    into: line`The new folder's people get it, others may lose it`,
    out: line`Old rules end: the new folder's people and who had it may get it, others lose it`,
    owns: line`which OWNS IT`,
    within: line`in`,
    yours: line`YOU OWN IT`,
  },
];
/** Within My Drive or one shared drive, whoever has the file itself keeps it. */
const STAYS = line`People with the new folder get it, with the old one may lose it`;

/** Whose the file is once it is moved, where that changes, and who has it then. */
const thenOf = (move: Moved, words: typeof CLEAREST) => {
  const { from_drive, owner_now, to_drive } = move;
  if (to_drive === undefined) {
    return from_drive === undefined
      ? line`. ${STAYS}`
      : line`: ${words.yours}. ${words.out}`;
  }
  const drive =
    to_drive === null
      ? line`in a shared drive whose name this account can't see`
      : line`${words.within} ${exact(to_drive)}`;
  const from =
    owner_now === undefined ? nothing : line`, no longer ${address(owner_now)}`;
  return line` ${drive}, ${words.owns}${from}. ${from_drive === undefined ? words.into : words.out}`;
};

/**
 * What a move does: whose the file is then, where that changes, and whom that lets back in. A shared
 * drive's files are its organisation's, and its rules hold only as long as they are in it. Another
 * drive's rules hold then, which may keep out whom a file was shared with.
 * https://developers.google.com/workspace/drive/api/guides/transfer-file
 * https://support.google.com/a/users/answer/12380484
 */
const moveLine = (move: Moved, to: string) => {
  const { from_drive, from_folder, owner_now, to_drive } = move;
  const lines = MOVE_WORDS.map((words) => {
    const all = isFolder(move.mime_type) ? line` ${words.all}` : nothing;
    const theirs =
      owner_now === undefined || to_drive !== undefined
        ? nothing
        : line`, owned by ${address(owner_now)},`;
    const drive =
      from_drive === undefined
        ? nothing
        : line` ${words.within} ${exact(from_drive)}`;
    const from = line`${exact(from_folder ?? "a folder Drive does not show")}${drive}`;
    return approvalLine(
      line`Move ${fileOf(move)}${all}${theirs} from ${from} to ${exact(to)}${thenOf(move, words)}`,
      { account: move.account }
    );
  });
  return clearest(lines);
};

const flagged = (
  flag: boolean | undefined,
  on: Said,
  off: Said
): readonly Said[] => {
  if (flag === undefined) {
    return [];
  }
  return [flag ? on : off];
};

export const { contract: updateAnyFile, describe: describeUpdateAnyFile } =
  asking({
    title: "Change a file others see",
    description:
      "Changes a file of a Google Drive account where google-drive::files::update refuses, since it changes what others may do or takes something from them: moves it out of or into a shared folder or shared drive, or somebody else's file; locks or unlocks a file others have; sets whether its editors may share it and its viewers may download, print and copy it; puts a file in the bin that others have too, that may be published, or that the account may not take out again. A file that is locked already is not locked again where Drive does not say whose lock it has: the person does that in Google Drive.",
    error: Failure,
    id: "google-drive::files::update-any",
    input: Schema.Struct({
      ...onFile,
      editors_can_share,
      from_folder: Schema.optionalKey(
        Schema.NullOr(FileName).annotate({
          description:
            "With to_folder: the name of the folder it is in now, or null where Drive shows none. Another one is refused.",
        })
      ),
      lock_reason,
      locked,
      restorable: Schema.optionalKey(
        Schema.Boolean.annotate({
          description:
            "With trashed: whether this account may take it out of the bin again. google-drive::files::update puts it there without asking where it may and nobody else has the file; its refusal says which to give. Said otherwise than Drive has it, the call is refused.",
        })
      ),
      to_folder: Schema.optionalKey(
        NamedFolder.annotate({
          description: "The folder to move it to.",
        })
      ),
      from_drive: Schema.optionalKey(
        FileName.annotate({
          description:
            "With to_folder, when it moves the file out of a shared drive (drive_id in google-drive::files::get): the name of that drive, which loses it. Into My Drive it goes only to a folder of the account's own. Not for a move within one shared drive. Said otherwise than Drive has it, the call is refused.",
        })
      ),
      owner_now: Schema.optionalKey(
        Email.annotate({
          description:
            "With to_folder, for a file in no shared drive that is somebody else's (owned_by_me false): who owns it now, as google-drive::permissions::list gives them. With to_drive they own it no longer. Said otherwise than Drive has it, the call is refused.",
        })
      ),
      to_drive: Schema.optionalKey(
        Schema.NullOr(FileName).annotate({
          description:
            "With to_folder, when that folder is in a shared drive the file is not in yet: the name of that drive, whose organisation owns the file from then on; null when google-drive::drives::get refuses to give it to this account, which may then have only the folder. Said otherwise than Drive has it, the call is refused.",
        })
      ),
      trashed: Schema.optionalKey(Schema.Literal(true)),
      viewers_can_copy,
    }).check(
      aReasonHasALock,
      Schema.makeFilter((input) => {
        const moves = input.to_folder !== undefined;
        if (moves !== (input.from_folder !== undefined)) {
          return "to_folder and from_folder go together";
        }
        if (
          !moves &&
          (input.from_drive !== undefined || input.to_drive !== undefined)
        ) {
          return "from_drive and to_drive go with to_folder";
        }
        if (
          input.owner_now !== undefined &&
          (!moves || input.from_drive !== undefined)
        ) {
          return "owner_now goes with to_folder and without from_drive: only a file in no shared drive has an owner to name";
        }
        if (
          input.to_drive !== undefined &&
          input.from_drive === undefined &&
          isFolder(input.mime_type)
        ) {
          return "Google's API moves no folder from My Drive into a shared drive: the person does it in Drive, or its files are moved one by one";
        }
        if ((input.trashed === true) !== (input.restorable !== undefined)) {
          return "restorable goes with trashed";
        }
        const others = [
          input.editors_can_share,
          input.locked,
          input.trashed,
          input.viewers_can_copy,
        ].some((each) => each !== undefined);
        if (moves && others) {
          return "a move goes alone: change the rest in a call of its own";
        }
        return moves || others
          ? true
          : "give to_folder, trashed, locked, editors_can_share or viewers_can_copy";
      })
    ),
    wrong: (input) =>
      input.to_folder === undefined ||
      shown(moveLine(input, input.to_folder.name)) !== undefined
        ? undefined
        : "its names are too long to show you whole: do this move in Google Drive",
    line: (input) => {
      if (input.to_folder !== undefined) {
        return moveLine(input, input.to_folder.name);
      }
      const bins = line`put it in the bin${isFolder(input.mime_type) ? line` with everything in it that this account or its shared drive owns` : nothing}, gone for good after 30 days for everyone who has it`;
      const does = [
        ...flagged(
          input.locked,
          line`lock it against everyone's edits and comments until it is unlocked${input.lock_reason === undefined ? nothing : line`, saying ${cut(input.lock_reason)}`}`,
          line`unlock it for edits, which may take back approvals given`
        ),
        ...flagged(
          input.editors_can_share,
          line`let its editors share it`,
          line`stop its editors sharing it`
        ),
        ...flagged(
          input.viewers_can_copy,
          line`let everyone who has it download, print and copy it`,
          line`stop its commenters and viewers downloading, printing and copying it`
        ),
        ...flagged(
          input.trashed,
          input.restorable === true
            ? line`${bins}; this account can take it out until then`
            : line`${bins}; this account can NOT take it out`,
          nothing
        ),
      ];
      return approvalLine(
        line`For ${fileOf(input)}: ${between(does, line`; `)}`,
        {
          account: input.account,
        }
      );
    },
    output: Changed,
  });
