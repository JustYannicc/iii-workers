// Making, changing and removing files, without their bytes, and the labels on them.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect";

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
]);

export const createFile = defineFunction({
  ...writes,
  description:
    "Creates an empty folder, Google Doc, Sheet or Slides in a Google Drive account, in My Drive or in a folder. Uploading a file's bytes is not possible yet.",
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
    type: NewType,
  }),
  output: FileDetails,
});

export const updateFile = defineFunction({
  ...writes,
  description:
    "Changes a file of a Google Drive account: renames it, describes it, stars it, moves it between folders, or moves it to or out of the trash (which can be undone, unlike google-drive::files::delete). Its content is not touched.",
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
    starred: Schema.optionalKey(Schema.Boolean),
    trashed: Schema.optionalKey(Schema.Boolean),
  }),
  output: FileDetails,
});

export const copyFile = defineFunction({
  ...writes,
  description:
    "Copies a file of a Google Drive account, optionally under a new name or into another folder. Folders cannot be copied.",
  error: Failure,
  id: "google-drive::files::copy",
  input: Schema.Struct({
    account,
    id: FileId,
    name: Schema.optionalKey(Schema.NonEmptyString),
    parent_id: Schema.optionalKey(Id),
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

export const cseToken = defineFunction({
  ...reads,
  description:
    "Gets a token for client-side encryption of a new or existing file in a Google Workspace account that has it turned on, for the encryption key service. Uploading the encrypted bytes is not possible yet.",
  error: Failure,
  id: "google-drive::files::cse-token",
  input: Schema.Struct({
    account,
    file_id: Schema.optionalKey(
      Id.annotate({ description: "An existing file; a new one unless given." })
    ),
    parent_id: Schema.optionalKey(
      Id.annotate({ description: "The folder a new file goes in." })
    ),
  }),
  output: Schema.Struct({
    file_id: Schema.String,
    jwt: Schema.String,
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
