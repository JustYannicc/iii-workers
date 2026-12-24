// What an upload or a copy may do beyond the person's own Drive, each a function of its own that
// runs once they approved exactly that call: an approval gate knows which function is called, not
// with what. The call names the files and the folder as Drive has them, so the person reads names
// and not ids, and the worker checks them before it does anything. No bytes are among the
// arguments: a new version is uploaded as a file of its own first, so the call stays short enough
// to be read whole wherever it is approved.
import { Schema } from "effect";
import { asking, closed } from "google-suite/asking";
import { fitted, whole } from "google-suite/words";

import { NamedFolder } from "./asks.ts";
import { account, Failure, Id } from "./common.ts";
import { FileDetails } from "./files.ts";

export { NotWhatWasApproved } from "google-suite/asking";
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

const UNITS = ["bytes", "KB", "MB", "GB", "TB"];
const sized = (size: string | null) => {
  if (size === null) {
    return "size unknown";
  }
  const bytes = Number(size);
  const unit = Math.min(
    Math.floor(Math.log10(Math.max(bytes, 1)) / 3),
    UNITS.length - 1
  );
  return `${unit === 0 ? bytes : (bytes / 1000 ** unit).toFixed(1)} ${UNITS[unit]}`;
};

const KINDS = new Map([
  [`${GOOGLE}document`, "a Google Doc"],
  [`${GOOGLE}form`, "a Google Form"],
  [`${GOOGLE}presentation`, "Google Slides"],
  [`${GOOGLE}spreadsheet`, "a Google Sheet"],
]);
/** What a file is: Google's own by name, any other by its type and size. */
const kind = ({ mime_type, size }: NamedFile) =>
  KINDS.get(mime_type) ?? `${whole(mime_type)}, ${sized(size)}`;

export const { contract: replaceFile, describe: describeReplace } = asking({
  description:
    "Gives a file in Google Drive the content of another one as its new version. Everyone who can open the file gets it, by its public link too; Drive keeps the version before for 30 days, or until there are 100 newer ones. Upload the new content with google-drive::files::upload first and name that file in `from`: the person's own and not shared. Both are files with bytes, not Google Docs, Sheets or Slides. The file stays where it is.",
  error: Failure,
  id: "google-drive::files::replace",
  input: Schema.Struct({
    account,
    file: closed(Named).annotate({
      description: "The file that gets the version.",
    }),
    from: closed(Named).annotate({
      description: "The file whose content it gets.",
    }),
  }).check(
    Schema.makeFilter(({ file, from }) =>
      [file, from].some((one) => one.mime_type.startsWith(GOOGLE))
        ? "a Google Doc, Sheet, Slides or Form has no bytes to take or replace: change it with its own worker"
        : undefined
    )
  ),
  line: ({ account: of, file, from }) =>
    fitted(
      () =>
        `Replace the content of the Drive file ${whole(file.name)} (${kind(file)}) with that of ${whole(from.name)} (${kind(from)}), for everyone who can open it`,
      of
    ),
  output: FileDetails,
});

const INTO = {
  document: "a Google Doc",
  presentation: "Google Slides",
  spreadsheet: "a Google Sheet whose formulas may fetch addresses",
} as const;

export const { contract: copyAnyFile, describe: describeCopyAny } = asking({
  description:
    "Copies a file of a Google Drive account where google-drive::files::copy refuses: into a shared folder, whose people then have the copy; a Google Sheet, whose copy brings a copy of the form it collects answers from; a Google Form, whose copy may take answers at once; another Google file, such as a script; or a file made a Google Sheet, whose formulas may fetch addresses. To put new content into a shared folder, upload it with google-drive::files::upload and copy it from there.",
  error: Failure,
  id: "google-drive::files::copy-any",
  input: Schema.Struct({
    account,
    convert_to: Schema.optionalKey(
      Schema.Literals(["document", "spreadsheet", "presentation"]).annotate({
        description: "Make the copy a Google Doc, Sheet or Slides.",
      })
    ),
    file: closed(Named).annotate({ description: "The file to copy." }),
    folder: closed(NamedFolder).annotate({
      description: "The folder for the copy.",
    }),
    new_name: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description: "The copy's name; Drive names it unless given.",
      })
    ),
  }),
  line: (input) =>
    fitted(() => {
      const along = [
        ...(input.convert_to === undefined
          ? []
          : [`made ${INTO[input.convert_to]}`]),
        ...(input.file.mime_type === `${GOOGLE}spreadsheet`
          ? ["with the form that fills it, if any"]
          : []),
        ...(input.file.mime_type === `${GOOGLE}form`
          ? ["which may take answers at once"]
          : []),
      ].join(", ");
      return `Copy the Drive file ${whole(input.file.name)} (${kind(input.file)})${along === "" ? "" : `, ${along},`}${input.new_name === undefined ? "" : ` as ${whole(input.new_name)}`} into the folder ${whole(input.folder.name)}, for everyone there; in a shared drive, that owns it`;
    }, input.account),
  output: FileDetails,
});
