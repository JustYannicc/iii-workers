// Making and copying files, without their bytes.
import { Schema } from "effect";
import { reads } from "google-suite";
import { asking, change } from "google-suite/asking";
import { defineFunction } from "iii-effect/contract";
import { approvalLine, cut, exact, line, nothing } from "person-approval/line";

import { FileName, NamedFolder } from "./asks.ts";
import { account, Failure, FileId, Id } from "./common.ts";
import { FileDetails } from "./files.ts";

export const NewType = Schema.Literals([
  "folder",
  "document",
  "spreadsheet",
  "presentation",
  "drawing",
  "shortcut",
]);

const target_id = Schema.optionalKey(
  Id.annotate({ description: "For a shortcut: the file it points to." })
);
const aShortcutHasATarget = Schema.makeFilter(
  (file: { readonly target_id?: string; readonly type: string }) =>
    (file.type === "shortcut") === (file.target_id !== undefined)
      ? undefined
      : "target_id goes with type shortcut, and only with it."
);

export const createFile = change({
  title: "Create a file",
  description:
    "Creates an empty folder, Google Doc, Sheet, Slides or Drawing in a Google Drive account, or a shortcut to another file (with target_id), in My Drive or in a folder that is not shared. Only the account can open it, even where an organisation has new files start open to everyone in it. A shared folder is refused: google-drive::files::create-any asks the person. A file with bytes is google-drive::files::upload.",
  error: Failure,
  id: "google-drive::files::create",
  input: Schema.Struct({
    account,
    description: Schema.optionalKey(Schema.String),
    name: Schema.NonEmptyString,
    parent_id: Schema.optionalKey(
      Id.annotate({
        description:
          "The folder to put it in, one that is not shared; My Drive's root unless given.",
      })
    ),
    target_id,
    type: NewType,
  }).check(aShortcutHasATarget),
  output: FileDetails,
});

const NEW = {
  document: line`a Google Doc`,
  drawing: line`a Google Drawing`,
  folder: line`a folder`,
  presentation: line`Google Slides`,
  shortcut: line`a shortcut`,
  spreadsheet: line`a Google Sheet`,
} as const;

export const { contract: createAnyFile, describe: describeCreateAnyFile } =
  asking({
    title: "Create a file in a shared place",
    description:
      "Creates what google-drive::files::create does in a shared folder or a shared drive, where everyone who has the folder gets it. A shortcut's title is seen by all of them, whether or not they can open the file it points to.",
    error: Failure,
    id: "google-drive::files::create-any",
    input: Schema.Struct({
      account,
      description: Schema.optionalKey(Schema.String),
      folder: NamedFolder.annotate({
        description: "The folder to put it in.",
      }),
      name: Schema.NonEmptyString,
      target_id,
      target_name: Schema.optionalKey(FileName),
      type: NewType,
    }).check(
      aShortcutHasATarget,
      Schema.makeFilter(
        (file) =>
          (file.target_id === undefined) === (file.target_name === undefined) ||
          "target_name goes with target_id"
      )
    ),
    line: (input) =>
      approvalLine(
        line`Put ${NEW[input.type]} called ${exact(input.name)}${input.target_name === undefined ? nothing : line`, to ${exact(input.target_name)}`}${input.description === undefined ? nothing : line`, described as ${cut(input.description)}`}, into the Drive folder ${exact(input.folder.name)}, for everyone there; in a shared drive, that owns it`,
        { account: input.account }
      ),
    output: FileDetails,
  });

export const copyFile = change({
  title: "Copy a file",
  callerBound: {
    no: "google-forms alone may copy a form here; everyone else is told the function that asks the person.",
  },
  description:
    "Copies a file of a Google Drive account, optionally under a new name or into another folder. The copy goes next to the original unless parent_id says where. A shared folder, a Google Sheet, a Google Form and a shortcut are refused: google-drive::files::copy-any copies the first three once the person approved it, and a shortcut's file is copied by its own id. Folders cannot be copied.",
  error: Failure,
  id: "google-drive::files::copy",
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

export const generateIds = defineFunction({
  title: "Reserve ids for new files",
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
  title: "Show who holds a file's encryption keys",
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
