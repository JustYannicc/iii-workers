// A spreadsheet as a file in Drive: copying, sharing, moving, trashing, importing, emailing, its
// versions and its comments. Google's Drive API does each of these, with Drive's own origin and
// scopes, which this worker does not hold; until a route through google-drive is built, each
// fails with NotOffered naming it. Each function takes the inputs it will keep.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect";
import { Id } from "signalbox-connect/service";

import { Done, refusing } from "./routes.ts";
import { account, Range, spreadsheet_id } from "./shared.ts";

const folder_id = Id.annotate({ description: "A Drive folder's id." });

export const copySpreadsheet = defineFunction({
  ...writes,
  ...refusing("Makes a copy of the spreadsheet (File > Make a copy)."),
  id: "google-sheets::spreadsheets::copy",
  input: Schema.Struct({
    account,
    folder_id: Schema.optionalKey(folder_id),
    spreadsheet_id,
    title: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
  }),
  output: Schema.Struct({ spreadsheet_id: Schema.String, url: Schema.String }),
});

export const shareSpreadsheet = defineFunction({
  ...writes,
  ...refusing(
    "Shares the spreadsheet with a person, a group, a domain or anyone with the link, or changes their access (Share)."
  ),
  id: "google-sheets::spreadsheets::share",
  input: Schema.Struct({
    account,
    message: Schema.optionalKey(Schema.String),
    notify: Schema.optionalKey(Schema.Boolean),
    role: Schema.Literals(["reader", "commenter", "writer", "owner"]),
    spreadsheet_id,
    with: Schema.Union([
      Schema.Struct({ email: Schema.String }),
      Schema.Struct({ domain: Schema.String }),
      Schema.Struct({ anyone_with_link: Schema.Literal(true) }),
    ]),
  }),
  output: Schema.Struct({ permission_id: Schema.String }),
});

export const moveSpreadsheet = defineFunction({
  ...writes,
  ...refusing("Moves the spreadsheet to a Drive folder (File > Move)."),
  id: "google-sheets::spreadsheets::move",
  input: Schema.Struct({ account, folder_id, spreadsheet_id }),
  output: Done,
});

export const trashSpreadsheet = defineFunction({
  ...writes,
  ...refusing(
    "Moves the spreadsheet to the trash, where Drive keeps it for 30 days (File > Move to trash)."
  ),
  id: "google-sheets::spreadsheets::trash",
  input: Schema.Struct({ account, spreadsheet_id }),
  output: Done,
});

export const importSpreadsheet = defineFunction({
  ...writes,
  ...refusing(
    "Makes a Google Sheet from an xlsx, ods or csv file (File > Import). CSV text into an existing tab works now: pasteData through google-sheets::spreadsheets::batch-update."
  ),
  id: "google-sheets::spreadsheets::import",
  input: Schema.Struct({
    account,
    base64: Schema.String.annotate({ description: "The file, base64." }),
    content_type: Schema.Literals([
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.oasis.opendocument.spreadsheet",
      "text/csv",
    ]),
    folder_id: Schema.optionalKey(folder_id),
    title: Schema.String.check(Schema.isMinLength(1)),
  }),
  output: Schema.Struct({ spreadsheet_id: Schema.String, url: Schema.String }),
});

export const emailSpreadsheet = defineFunction({
  ...writes,
  ...refusing(
    "Emails the spreadsheet as an attachment, or a note to its collaborators (File > Email)."
  ),
  id: "google-sheets::spreadsheets::email",
  input: Schema.Struct({
    account,
    format: Schema.Literals(["xlsx", "ods", "pdf", "csv", "tsv"]),
    message: Schema.optionalKey(Schema.String),
    spreadsheet_id,
    subject: Schema.String,
    to: Schema.Array(Schema.String).check(Schema.isMinLength(1)),
  }),
  output: Done,
});

export const listVersions = defineFunction({
  ...reads,
  ...refusing(
    "Lists the spreadsheet's versions: when, and who made them (File > Version history)."
  ),
  id: "google-sheets::versions::list",
  input: Schema.Struct({ account, spreadsheet_id }),
  output: Schema.Struct({
    versions: Schema.Array(
      Schema.Struct({
        by: Schema.NullOr(Schema.String),
        id: Schema.String,
        modified_at: Schema.String,
      })
    ),
  }),
});

const Comment = Schema.Struct({
  anchor: Schema.NullOr(Schema.String).annotate({
    description: "The cell it is on, such as Sheet1!B4.",
  }),
  author: Schema.String,
  created_at: Schema.String,
  id: Schema.String,
  replies: Schema.Array(
    Schema.Struct({
      author: Schema.String,
      created_at: Schema.String,
      text: Schema.String,
    })
  ),
  resolved: Schema.Boolean,
  text: Schema.String,
});

export const listComments = defineFunction({
  ...reads,
  ...refusing("Lists the spreadsheet's comments, with their replies."),
  id: "google-sheets::comments::list",
  input: Schema.Struct({
    account,
    include_resolved: Schema.optionalKey(Schema.Boolean),
    spreadsheet_id,
  }),
  output: Schema.Struct({ comments: Schema.Array(Comment) }),
});

export const addComment = defineFunction({
  ...writes,
  ...refusing(
    "Comments on a cell, replies to a comment, or resolves one (Insert > Comment). A +email in the text assigns it."
  ),
  id: "google-sheets::comments::add",
  input: Schema.Struct({
    account,
    cell: Schema.optionalKey(Range),
    reply_to: Schema.optionalKey(Schema.String),
    resolve: Schema.optionalKey(Schema.Boolean),
    spreadsheet_id,
    text: Schema.String,
  }),
  output: Schema.Struct({ id: Schema.String }),
});

export const insertFileChip = defineFunction({
  ...writes,
  ...refusing(
    "Puts a smart chip for a Drive file in a cell (type @ and the file's name)."
  ),
  id: "google-sheets::chips::insert-file",
  input: Schema.Struct({
    account,
    cell: Range,
    file_url: Schema.String,
    spreadsheet_id,
  }),
  output: Done,
});
