// Making, changing and removing files, without their bytes, and the labels on them.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  Deleted,
  Failure,
  FileId,
  Id,
  NextPage,
  PageInput,
} from "./common.ts";
import { FileDetails } from "./files.ts";

export const NewType = Schema.Literals([
  "folder",
  "document",
  "spreadsheet",
  "presentation",
  "drawing",
  "shortcut",
]);

export const createFile = defineFunction({
  ...writes,
  description:
    "Creates an empty folder, Google Doc, Sheet, Slides or Drawing in a Google Drive account, or a shortcut to another file (with target_id), in My Drive or in a folder. Only the account can open it, and whoever the folder is shared with, even where an organisation has new files start open to everyone in it. A file with bytes is google-drive::files::upload.",
  error: Failure,
  id: "google-drive::files::create",
  input: Schema.Struct({
    account,
    description: Schema.optionalKey(Schema.String),
    name: Schema.NonEmptyString,
    parent_id: Schema.optionalKey(
      Id.annotate({
        description: "The folder to put it in; My Drive's root unless given.",
      })
    ),
    target_id: Schema.optionalKey(
      Id.annotate({ description: "For a shortcut: the file it points to." })
    ),
    type: NewType,
  }).check(
    Schema.makeFilter((file) =>
      (file.type === "shortcut") === (file.target_id !== undefined)
        ? undefined
        : "target_id goes with type shortcut, and only with it."
    )
  ),
  output: FileDetails,
});

export const updateFile = defineFunction({
  ...writes,
  description:
    "Changes a file of a Google Drive account: renames, describes or stars it, colors a folder, moves it between folders, moves it to or out of the trash (which can be undone, unlike google-drive::files::delete), locks it against edits, or sets whether editors may share it and viewers may download, print or copy it. Its content is not touched.",
  error: Failure,
  id: "google-drive::files::update",
  input: Schema.Struct({
    account,
    add_parents: Schema.optionalKey(
      Schema.Array(Id).annotate({ description: "Folders to add it to." })
    ),
    description: Schema.optionalKey(Schema.String),
    id: FileId,
    name: Schema.optionalKey(Schema.NonEmptyString),
    remove_parents: Schema.optionalKey(
      Schema.Array(Id).annotate({
        description: "Folders to take it out of; with add_parents, a move.",
      })
    ),
    editors_can_share: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Editors may change who it is shared with; true by default. Not for files in shared drives, whose restrictions decide it.",
      })
    ),
    folder_color: Schema.optionalKey(
      Schema.String.check(Schema.isPattern(/^#[0-9A-Fa-f]{6}$/u)).annotate({
        description: "A folder's color as #RRGGBB; Drive picks its nearest.",
      })
    ),
    locked: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Lock the content against edits, or unlock it.",
      })
    ),
    lock_reason: Schema.optionalKey(Schema.String),
    starred: Schema.optionalKey(Schema.Boolean),
    trashed: Schema.optionalKey(Schema.Boolean),
    viewers_can_copy: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Commenters and viewers may download, print and copy it.",
      })
    ),
  }).check(
    Schema.makeFilter((change) =>
      change.lock_reason === undefined || change.locked === true
        ? undefined
        : "lock_reason goes with locked true: Drive keeps a reason only on a lock."
    )
  ),
  output: FileDetails,
});

export const copyFile = defineFunction({
  callerBound: {
    no: "google-forms alone may copy a form here; everyone else is told the function that asks the person.",
  },
  ...writes,
  description:
    "Copies a file of a Google Drive account, optionally under a new name or into another folder. The copy goes next to the original unless parent_id says where. A shared folder, a Google Sheet, a Google Form and a shortcut are refused: google-drive::files::copy-any copies the first three once the person approved it, and a shortcut's file is copied by its own id. Folders cannot be copied.",
  error: Failure,
  id: "google-drive::files::copy",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account,
    id: FileId,
    name: Schema.optionalKey(Schema.NonEmptyString),
    parent_id: Schema.optionalKey(
      Id.annotate({
        description:
          "The folder for the copy, one that is not shared; root is My Drive. The original's unless given.",
      })
    ),
  }),
  output: FileDetails,
});

export const deleteFile = defineFunction({
  ...writes,
  description:
    "Deletes a file of a Google Drive account for good, without the trash; a folder takes everything in it along. To be able to undo it, use google-drive::files::update with trashed true instead.",
  error: Failure,
  id: "google-drive::files::delete",
  input: Schema.Struct({ account, id: FileId }),
  output: Deleted,
});

export const emptyTrash = defineFunction({
  ...writes,
  description:
    "Deletes everything in the trash of a Google Drive account, or of one shared drive, for good.",
  error: Failure,
  id: "google-drive::files::empty-trash",
  input: Schema.Struct({
    account,
    drive_id: Schema.optionalKey(
      Id.annotate({ description: "A shared drive; My Drive unless given." })
    ),
  }),
  output: Schema.Struct({ emptied: Schema.Boolean }),
});

export const generateIds = defineFunction({
  ...reads,
  description:
    "Reserves ids for files not created yet in a Google Drive account; Drive accepts them on a create or copy.",
  error: Failure,
  id: "google-drive::files::generate-ids",
  input: Schema.Struct({
    account,
    count: Schema.optionalKey(
      Schema.Int.check(
        Schema.isBetween({ maximum: 1000, minimum: 1 })
      ).annotate({ description: "How many; 10 unless given." })
    ),
  }),
  output: Schema.Struct({ ids: Schema.Array(Schema.String) }),
});

export const cseKeyService = defineFunction({
  ...reads,
  description:
    "Says which key service holds the client-side encryption keys of a file in a Google Workspace account that has client-side encryption on. Drive also issues a token for that key service; the token is a credential, so connect withholds it from the answer before it leaves connect, and this worker never sees or returns it. Uploading encrypted bytes is not possible yet.",
  error: Failure,
  id: "google-drive::files::cse-key-service",
  input: Schema.Struct({
    account,
    // Required: without a file Google reserves a new id, which would make this read a write.
    file_id: Id.annotate({ description: "The file." }),
  }),
  output: Schema.Struct({
    file_id: Schema.String,
    kacls_id: Schema.NullOr(Schema.String),
    kacls_name: Schema.NullOr(Schema.String),
  }),
});

/** A label on a file: its fields, each with its values as text. */
export const Label = Schema.Struct({
  fields: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      type: Schema.String.annotate({
        description: "text, integer, dateString, selection or user.",
      }),
      values: Schema.Array(Schema.String).annotate({
        description:
          "The values as text: dates as YYYY-MM-DD, people as email addresses.",
      }),
    })
  ),
  id: Schema.String,
  revision_id: Schema.NullOr(Schema.String),
});

export const listLabels = defineFunction({
  ...reads,
  description:
    "Lists the labels on a file of a Google Drive account (Google Workspace labels), with their field values.",
  error: Failure,
  id: "google-drive::labels::list",
  input: Schema.Struct({
    account,
    file_id: FileId,
    ...PageInput(100, "100"),
  }),
  output: Schema.Struct({
    labels: Schema.Array(Label),
    next_page_token: NextPage,
  }),
});

const Values = Schema.optionalKey(Schema.Array(Schema.String));

export const modifyLabels = defineFunction({
  ...writes,
  description:
    "Adds, changes or removes labels on a file of a Google Drive account, all or none. Answers the labels added or changed.",
  error: Failure,
  id: "google-drive::labels::modify",
  input: Schema.Struct({
    account,
    changes: Schema.Array(
      Schema.Struct({
        fields: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              dates: Values.annotate({ description: "As YYYY-MM-DD." }),
              field_id: Schema.String,
              integers: Values.annotate({
                description: "Whole numbers, as text.",
              }),
              selections: Values.annotate({ description: "Choice ids." }),
              texts: Values,
              unset: Schema.optionalKey(Schema.Boolean),
              users: Values.annotate({ description: "Email addresses." }),
            })
          )
        ),
        label_id: Schema.String,
        remove: Schema.optionalKey(
          Schema.Boolean.annotate({
            description: "Take the label off the file.",
          })
        ),
      })
    ).check(Schema.isMinLength(1)),
    file_id: FileId,
  }),
  output: Schema.Struct({ labels: Schema.Array(Label) }),
});
