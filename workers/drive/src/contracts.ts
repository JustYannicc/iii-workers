/* oxlint-disable no-redeclare, max-classes-per-file -- a schema and its type share a name; the failures are one-line classes. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Google account; without it the default account is used.
import { Schema } from "effect";
import { defineFunction } from "iii-effect";
import { Id } from "signalbox-connect/service";

import { service } from "./service.ts";

export { ServiceRefused, UnexpectedAnswer } from "signalbox-connect/service";

/** A file that cannot be read as text, such as an image or a PDF. */
export class NotText extends Schema.TaggedError<NotText>()("NotText", {
  mime_type: Schema.String,
}) {
  override get message() {
    return `The file is ${this.mime_type}, which cannot be read as text.`;
  }
}

/** A Google item that has no file to download, such as a form or a folder. */
export class NotDownloadable extends Schema.TaggedError<NotDownloadable>()(
  "NotDownloadable",
  { mime_type: Schema.String }
) {
  override get message() {
    return `The item is ${this.mime_type}, which has no file to download.`;
  }
}

/** What any Drive function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
const { account } = service;

/** One file, with the fields this worker stands behind. */
export const File = Schema.Struct({
  id: Schema.String,
  mime_type: Schema.String.annotate({
    description:
      "Such as application/vnd.google-apps.document for a Google Doc, or application/pdf.",
  }),
  modified_at: Schema.String,
  name: Schema.String,
  web_link: Schema.NullOr(Schema.String).annotate({
    description: "Where a person opens it in the browser.",
  }),
});
export type File = typeof File.Type;

export const listFiles = defineFunction({
  description:
    "Finds files in a Google Drive account, most recently changed first. query is Drive's own search language, such as name contains 'budget' or fullText contains 'invoice'.",
  error: Failure,
  id: "drive::files::list",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        {
          description: "Most files to return, 20 unless given.",
        }
      )
    ),
    page_token: Schema.optionalKey(Schema.String),
    query: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    files: Schema.Array(File),
    next_page_token: Schema.NullOr(Schema.String).annotate({
      description:
        "Pass as page_token to read the next page; null on the last page.",
    }),
  }),
});

export const getFile = defineFunction({
  description:
    "Reads what is known about one file of a Google Drive account, not its content.",
  error: Failure,
  id: "drive::files::get",
  input: Schema.Struct({ account, id: Id }),
  output: File,
});

export const downloadFile = defineFunction({
  description:
    "Downloads a file of a Google Drive account as it is, base64-encoded: an image, a PDF, any file. A Google Doc or Slides comes as PDF, a Sheet as an Excel file. Files larger than connect allows fail with AnswerTooLarge.",
  error: Schema.Union([Failure, NotDownloadable]),
  id: "drive::files::download",
  input: Schema.Struct({ account, id: Id }),
  output: Schema.Struct({
    base64: Schema.String.annotate({
      description: "The file's bytes, base64-encoded.",
    }),
    mime_type: Schema.String.annotate({
      description:
        "The type of what was downloaded, which for a Google file is the type it was exported as.",
    }),
    name: Schema.String,
  }),
});

export const readFile = defineFunction({
  description:
    "Reads a file of a Google Drive account as text: a Google Doc or Slides as plain text, a Sheet as CSV of its first sheet, a text file as it is. Other files fail with NotText.",
  error: Schema.Union([Failure, NotText]),
  id: "drive::files::read",
  input: Schema.Struct({ account, id: Id }),
  output: Schema.Struct({
    mime_type: Schema.String,
    name: Schema.String,
    text: Schema.String,
    truncated: Schema.Boolean.annotate({
      description:
        "The text was longer than 100,000 characters and was cut there.",
    }),
  }),
});
