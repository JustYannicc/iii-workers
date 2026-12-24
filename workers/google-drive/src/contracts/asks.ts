// What the calls that ask share: the file as the person approving one reads it, by its name and what
// it is, never by an id. The worker reads those again once they approved, and changes nothing when
// Drive has them otherwise.
import { Schema } from "effect";
import { ENOUGH, whole } from "google-suite/words";

import { account, FileId, Id } from "./common.ts";

const FOLDER = "application/vnd.google-apps.folder";

const asked = "for the person approving the call. Another one is refused.";

export const FileName = Schema.NonEmptyString.annotate({
  description: `Its name as google-drive::files::get gives it (a shared drive's as google-drive::drives::get does), ${asked}`,
});
export const MimeType = Schema.NonEmptyString.annotate({
  description: `Its type as google-drive::files::get gives it, ${asked}`,
});

/** The file a call is about. */
export const onFile = {
  account,
  file_id: FileId.annotate({ description: "The file or shared drive's id." }),
  file_name: FileName,
  mime_type: MimeType,
};

/** A folder by its id, with the name the person reads. */
export const NamedFolder = Schema.Struct({
  id: Id.annotate({ description: "root is My Drive." }),
  name: FileName,
});

export const start = (of: string) =>
  Schema.String.check(Schema.isMaxLength(ENOUGH)).annotate({
    description: `${of}, for the person approving the call: whole, or the first 150 to ${ENOUGH} characters of a longer one, cut between two characters. Anything else is refused.`,
  });

/** Who did something, by email, or by name where Drive gives no address. */
export const Who = Schema.NullOr(Schema.String).annotate({
  description: `Their email, or their name where there is none, as this worker's reads answer it; null when neither is there, ${asked}`,
});
export const who = (person: string | null) =>
  person === null ? "someone Drive does not name" : whole(person);

const KINDS = new Map([
  [FOLDER, "the folder"],
  ["application/vnd.google-apps.document", "the Google Doc"],
  ["application/vnd.google-apps.drawing", "the Google Drawing"],
  ["application/vnd.google-apps.form", "the Google Form"],
  ["application/vnd.google-apps.presentation", "the Google Slides"],
  ["application/vnd.google-apps.shortcut", "the shortcut"],
  ["application/vnd.google-apps.spreadsheet", "the Google Sheet"],
]);

export const isFolder = (type: string) => type === FOLDER;

/** A file as a line names it: what it is, and its whole name. */
export const fileOf = (file: {
  readonly file_name: string;
  readonly mime_type: string;
}) =>
  `${KINDS.get(file.mime_type) ?? "the Drive file"} ${whole(file.file_name)}`;

/**
 * A moment, strictly as RFC 3339 writes it: a looser reading would let words stand in the line that
 * the time sent does not have.
 */
export const Moment = Schema.String.check(
  Schema.isPattern(
    /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u
  ),
  Schema.makeFilter(
    (time: string) =>
      !Number.isNaN(Date.parse(time)) || "is no day in the calendar"
  )
).annotate({
  description: "An RFC 3339 time, such as 2026-12-24T17:00:00Z.",
});

/** The addresses in a text, whole: Google tells those a comment names. */
export const naming = (text: string) => {
  const found =
    text.match(/[^\s@<>()[\]",;:]+@[^\s@<>()[\]",;:]+\.[^\s@<>()[\]",;:]+/gu) ??
    [];
  const named = [...new Set(found)].map(whole);
  return named.length === 0 ? "" : `, naming ${named.join(", ")}`;
};
