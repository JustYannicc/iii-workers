// Changing a file but not its content: what runs, and what asks since others are concerned.
import { Schema } from "effect";
import { asking, change, closed } from "google-suite/asking";
import { fitted, quoted, whole } from "google-suite/words";

import { FileName, fileOf, NamedFolder, onFile, withAll } from "./asks.ts";
import { account, Failure, FileId, Id } from "./common.ts";
import { FileDetails } from "./files.ts";

const lock_reason = Schema.optionalKey(Schema.String);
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
  restorable_until: Schema.NullOr(Schema.String).annotate({
    description:
      "For a file just put in the bin: until when it can be taken out again, 30 days, after which Drive deletes it for good. Emptying the bin does that sooner.",
  }),
});

export const updateFile = change({
  description:
    "Changes a file of a Google Drive account in ways that can be taken back, and answers how it was in before: renames, describes or stars it, colors a folder, moves it between folders nobody else has, or puts it in the bin and out of it. The bin takes a file, a shared drive's too, only where the account may take it out again. Locking it, and who may share, download, print or copy it, only while nobody else has the file, and no limit on its editors or owner's lock would be lost. The rest is refused: google-drive::files::update-any asks the person. Its content is not touched.",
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

/**
 * Who owns a file once it is moved, where that changes: a shared drive's files are its organisation's,
 * and one moved out of it belongs to who moved it.
 * https://developers.google.com/workspace/drive/api/guides/transfer-file
 */
const ownerThen = (move: {
  readonly from_drive?: string;
  readonly to_drive?: string;
}) => {
  const { from_drive, to_drive } = move;
  if (to_drive === undefined) {
    return from_drive === undefined
      ? ""
      : `YOU OWN IT THEN, shared drive ${whole(from_drive)} loses it; `;
  }
  const loses =
    from_drive === undefined
      ? "only a manager can move it out"
      : `${whole(from_drive)} loses it`;
  return `shared drive ${whole(to_drive)}'s ORGANISATION OWNS IT THEN, ${loses}; `;
};

const flagged = (
  flag: boolean | undefined,
  on: string,
  off: string
): readonly string[] => {
  if (flag === undefined) {
    return [];
  }
  return [flag ? on : off];
};

export const { contract: updateAnyFile, describe: describeUpdateAnyFile } =
  asking({
    description:
      "Changes a file of a Google Drive account where google-drive::files::update refuses, since it changes what others may do or takes something from them: moves it out of or into a shared folder or shared drive, or somebody else's file; locks or unlocks a file others have; sets whether its editors may share it and its viewers may download, print and copy it; puts a file in the bin that the account may not take out again.",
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
            "With trashed: whether this account may take it out of the bin again. google-drive::files::update puts it there without asking where it may. Said otherwise than Drive has it, the call is refused.",
        })
      ),
      to_folder: Schema.optionalKey(
        closed(NamedFolder).annotate({
          description: "The folder to move it to.",
        })
      ),
      from_drive: Schema.optionalKey(
        FileName.annotate({
          description:
            "With to_folder, when it moves the file out of a shared drive (drive_id in google-drive::files::get): the name of that drive, which loses it. Not for a move within one. Said otherwise than Drive has it, the call is refused.",
        })
      ),
      to_drive: Schema.optionalKey(
        FileName.annotate({
          description:
            "With to_folder, when that folder is in a shared drive the file is not in yet: the name of that drive, whose organisation owns the file from then on. Said otherwise than Drive has it, the call is refused.",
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
        if ((input.trashed === true) !== (input.restorable !== undefined)) {
          return "restorable goes with trashed";
        }
        return [
          input.editors_can_share,
          input.locked,
          input.to_folder,
          input.trashed,
          input.viewers_can_copy,
        ].some((each) => each !== undefined)
          ? true
          : "give to_folder, trashed, locked, editors_can_share or viewers_can_copy";
      })
    ),
    line: (input) =>
      fitted((most) => {
        const does = [
          ...(input.to_folder === undefined
            ? []
            : [
                `move it from ${whole(input.from_folder ?? "a folder Drive does not show")} to ${whole(input.to_folder.name)}: ${ownerThen(input)}that folder's people get it, the old one's may lose it`,
              ]),
          ...flagged(
            input.locked,
            `lock it against everyone's edits${input.lock_reason === undefined ? "" : `, saying ${quoted(input.lock_reason, most)}`}`,
            "unlock it for edits"
          ),
          ...flagged(
            input.editors_can_share,
            "let its editors share it",
            "stop its editors sharing it"
          ),
          ...flagged(
            input.viewers_can_copy,
            "let everyone who has it download, print and copy it",
            "stop its viewers downloading, printing and copying it"
          ),
          ...flagged(
            input.trashed,
            input.restorable === true
              ? "put it in the bin, for everyone who has it, where this account can take it out again for 30 days"
              : "put it in the bin, for everyone who has it, where this account can NOT take it out again: gone for good after 30 days",
            ""
          ),
        ];
        return `For ${fileOf(input)}${input.to_folder === undefined ? "" : withAll(input.mime_type)}: ${does.join("; ")}`;
      }, input.account),
    output: Changed,
  });
