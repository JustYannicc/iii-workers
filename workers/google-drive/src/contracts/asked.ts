// What an upload or a copy may do beyond the person's own Drive, each a function of its own that
// runs once they approved exactly that call: an approval gate knows which function is called, not
// with what. The call names the files and the folder as Drive has them, so the person reads names
// and not ids, and the worker checks them before it does anything. No bytes are among the
// arguments: a new version is uploaded as a file of its own first, so the call stays short enough
// to be read whole wherever it is approved.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";

import { account, Failure, Id } from "./common.ts";
import { FileDetails } from "./files.ts";

export { NeedsPersonApproval } from "person-approval/contract";

const asDriveSays =
  "as google-drive::files::get gives it, for the person approving the call. Another one is refused.";

/** A file by its id, with what the person approving the call reads of it. */
const Named = Schema.Struct({
  id: Id,
  mime_type: Schema.NonEmptyString.annotate({
    description: `Its type, ${asDriveSays}`,
  }),
  name: Schema.NonEmptyString.annotate({
    description: `Its name, ${asDriveSays}`,
  }),
  size: Schema.NullOr(
    Schema.String.check(Schema.isPattern(/^\d{1,20}$/u))
  ).annotate({ description: `Its size in bytes, ${asDriveSays}` }),
});
export type NamedFile = typeof Named.Type;

const GOOGLE = "application/vnd.google-apps.";

const REPLACE = { id: "google-drive::files::replace" };
export const replaceFile = defineFunction({
  ...REPLACE,
  approvalDescribe: describeId(REPLACE),
  description:
    "Gives a file in Google Drive the content of another one as its new version. Everyone who can open the file gets it, by its public link too; Drive keeps the version before for 30 days, or until there are 100 newer ones. Upload the new content with google-drive::files::upload first and name that file in `from`: the person's own and not shared. Both are files with bytes, not Google Docs, Sheets or Slides. The file stays where it is. Runs only after the person approves exactly this call.",
  error: Schema.Union([Failure, NeedsPersonApproval]),
  input: Schema.Struct({
    account,
    file: Named.annotate({ description: "The file that gets the version." }),
    from: Named.annotate({ description: "The file whose content it gets." }),
  }).check(
    Schema.makeFilter(({ file, from }) =>
      [file, from].some((one) => one.mime_type.startsWith(GOOGLE))
        ? "a Google Doc, Sheet, Slides or Form has no bytes to take or replace: change it with its own worker"
        : undefined
    )
  ),
  onBehalf: "sends",
  output: FileDetails,
});
export const describeReplace = describeContract(replaceFile);

const COPY_ANY = { id: "google-drive::files::copy-any" };
export const copyAnyFile = defineFunction({
  ...COPY_ANY,
  approvalDescribe: describeId(COPY_ANY),
  description:
    "Copies a file of a Google Drive account where google-drive::files::copy refuses: into a shared folder, whose people then have the copy; a Google Sheet, whose copy brings a copy of the form it collects answers from; a Google Form, whose copy may take answers at once; another Google file, such as a script; or a file made a Google Sheet, whose formulas may fetch addresses. To put new content into a shared folder, upload it with google-drive::files::upload and copy it from there. Runs only after the person approves exactly this call.",
  error: Schema.Union([Failure, NeedsPersonApproval]),
  input: Schema.Struct({
    account,
    convert_to: Schema.optionalKey(
      Schema.Literals(["document", "spreadsheet", "presentation"]).annotate({
        description: "Make the copy a Google Doc, Sheet or Slides.",
      })
    ),
    file: Named.annotate({ description: "The file to copy." }),
    folder: Schema.Struct({
      id: Id.annotate({ description: "root is My Drive." }),
      name: Schema.NonEmptyString.annotate({
        description: `The folder's name, ${asDriveSays}`,
      }),
    }).annotate({ description: "The folder for the copy." }),
    new_name: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description: "The copy's name; Drive names it unless given.",
      })
    ),
  }),
  onBehalf: "sends",
  output: FileDetails,
});
export const describeCopyAny = describeContract(copyAnyFile);
