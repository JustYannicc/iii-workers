// Files as bytes, base64 both ways: download, upload, earlier versions. Connect carries one answer
// up to its most_answer_megabytes setting (10 MB unless changed); a larger file fails with
// AnswerTooLarge.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { account, Base64, Failure, FileId, Id } from "./common.ts";
import { FileDetails, FileOrLink } from "./files.ts";
import { NotOffered } from "./planned.ts";
import { WholeOnly } from "./whole-only.ts";

/** A Google item that has no file to download, such as a form, a site or a folder. */
export class NotDownloadable extends Schema.TaggedError<NotDownloadable>()(
  "NotDownloadable",
  { mime_type: Schema.String }
) {
  override get message() {
    return `The item is ${this.mime_type}, which has no file to download.`;
  }
}

/** The most one part may ask for: connect carries an answer up to its most_answer_megabytes. */
export const MOST_PART_BYTES = 64 * 1024 * 1024;

const Downloaded = Schema.Struct({
  base64: Base64,
  id: Schema.String,
  mime_type: Schema.String.annotate({
    description:
      "The type of what was downloaded; for a Google file, the type it was exported as.",
  }),
  name: Schema.String,
  part: Schema.optionalKey(
    Schema.Struct({
      offset: Schema.Int.annotate({
        description: "Where the part starts in the file.",
      }),
      total: Schema.Int.annotate({ description: "The whole file's bytes." }),
    }).annotate({ description: "Only when a range was asked for." })
  ),
  size: Schema.Int.annotate({ description: "Bytes." }),
});

export const downloadFile = defineFunction({
  ...reads,
  description:
    "Downloads a file of a Google Drive account as it is, base64-encoded: an image, a PDF, any file. A Google Doc comes as PDF or Word, a Sheet as Excel, Slides as PDF or PowerPoint, a Drawing as PDF or PNG. A shortcut is followed. Larger than connect passes on: AnswerTooLarge. With `range`, only those bytes of a file stored in Drive, so a file of any size is read in parts; a Google file is exported whole and fails with WholeOnly.",
  error: Schema.Union([Failure, NotDownloadable, WholeOnly]),
  id: "google-drive::files::download",
  input: Schema.Struct({
    account,
    as: Schema.optionalKey(
      Schema.Literals(["pdf", "office", "png"]).annotate({
        description:
          "For a Google file: pdf (the default for Docs, Slides and Drawings), office (Word, Excel, PowerPoint; the default for Sheets), or png for a Drawing; a format the file has not (png for a Doc, office for a Drawing) gives PDF. Ignored for other files.",
      })
    ),
    id: FileOrLink,
    range: Schema.optionalKey(
      Schema.Struct({
        length: Schema.Int.check(
          Schema.isBetween({ maximum: MOST_PART_BYTES, minimum: 1 })
        ).annotate({
          description:
            "How many bytes, at most 64 MiB and no more than connect passes on (its most_answer_megabytes); fewer come back at the file's end.",
        }),
        offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
          description: "The first byte, counting from 0.",
        }),
      }).annotate({
        description: "Read only these bytes of a file stored in Drive.",
      })
    ),
  }),
  output: Downloaded,
});

export const uploadFile = defineFunction({
  callerBound: {
    no: "google-sheets alone may turn a table with formulas into a Sheet here; everyone else is told the function that asks the person.",
  },
  ...writes,
  description:
    "Uploads a new file into a Google Drive account, in My Drive or a folder that is not shared, optionally converting it to a Google Doc, Sheet or Slides. Three things are refused, and each works by uploading the file as it is to My Drive and then calling a function that asks the person: a shared folder and a Google Sheet that may fetch an address (an Excel workbook with a formula such as IMAGE, macros, connections or a pivot table, any other Office file, or a table with a function) with google-drive::files::copy-any, a new version of an existing file with google-drive::files::replace. One multipart request, which Google means for files of 5 MB or less; resumable upload, for larger files, is not used.",
  error: Failure,
  id: "google-drive::files::upload",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account,
    base64: Base64,
    content_type: Schema.String.check(
      Schema.isPattern(
        /^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+(?:; ?[^\r\n]*)?$/u
      )
    ).annotate({
      description: "Such as application/pdf or image/png.",
    }),
    convert_to: Schema.optionalKey(
      Schema.Literals(["document", "spreadsheet", "presentation"]).annotate({
        description:
          "Make it a Google Doc, Sheet or Slides, as Drive's upload setting does.",
      })
    ),
    description: Schema.optionalKey(Schema.String),
    name: Schema.NonEmptyString,
    parent_id: Schema.optionalKey(
      Id.annotate({
        description:
          "The folder to put it in, one that is not shared; My Drive unless given.",
      })
    ),
    replace_id: Schema.optionalKey(
      // Left out, it would be dropped unread, and the call would make a second file.
      FileId.annotate({
        description:
          "Always refused: google-drive::files::replace gives a file a new version.",
      })
    ),
  }),
  output: FileDetails,
});

export const downloadRevision = defineFunction({
  ...reads,
  description:
    "Downloads an earlier version of a file with bytes (not a Google Doc, Sheet or Slides), base64-encoded.",
  error: Schema.Union([Failure, NotDownloadable]),
  id: "google-drive::revisions::download",
  input: Schema.Struct({ account, file_id: FileId, id: Id }),
  output: Downloaded,
});

export const restoreRevision = defineFunction({
  ...writes,
  description:
    "Makes an earlier version of a file with bytes the current one, by uploading it again as a new version. A Google Doc, Sheet or Slides fails with NotOffered: Google's API cannot restore their versions.",
  error: Schema.Union([Failure, NotOffered]),
  id: "google-drive::revisions::restore",
  input: Schema.Struct({ account, file_id: FileId, id: Id }),
  output: FileDetails,
});
