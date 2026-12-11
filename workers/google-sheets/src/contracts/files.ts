import { Id } from "connect/service";
// A spreadsheet as a file in Drive: copying, sharing, moving, trashing, importing, emailing, its
// versions and its comments. Google's Drive API does most of these, with Drive's own origin and
// scopes, which this worker does not hold; until a route through google-drive is built, each
// fails with NotOffered naming it. Each function takes the inputs it will keep.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { Done, NotOffered, refusing } from "./routes.ts";
import { account, Failure, Range, sheet_id, spreadsheet_id } from "./shared.ts";

const folder_id = Id.annotate({ description: "A Drive folder's id." });

/** A struct whose optional fields are alternatives: exactly one of them is given. */
const exactlyOne = <S extends Schema.Top & { readonly Type: object }>(
  schema: S,
  names: string
) =>
  schema.check(
    Schema.makeFilter(
      (value: object) =>
        Object.keys(value).length === 1 || `exactly one of ${names}`
    )
  );

const Cell = Range.annotate({ description: "One cell, such as Sheet1!B4." });

const page_size = Schema.optionalKey(
  Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate({
    description: "Most to return, 20 unless given.",
  })
);
const page_token = Schema.optionalKey(Schema.String);
const next_page_token = Schema.NullOr(Schema.String).annotate({
  description:
    "Pass as page_token to read the next page; null on the last page.",
});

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
    "Gives a person, a group, a domain or anyone with the link access to the spreadsheet, changes it, or takes it away (role none) (Share)."
  ),
  id: "google-sheets::spreadsheets::share",
  input: Schema.Struct({
    account,
    allow_discovery: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "For a domain or anyone: findable in search, not only by link.",
      })
    ),
    expires_at: Schema.optionalKey(
      Schema.String.annotate({
        description: "An ISO time; for a person or a group.",
      })
    ),
    message: Schema.optionalKey(Schema.String),
    notify: Schema.optionalKey(Schema.Boolean),
    role: Schema.Literals([
      "reader",
      "commenter",
      "writer",
      "owner",
      "none",
    ]).annotate({
      description:
        "none takes access away; owner transfers ownership to a person.",
    }),
    spreadsheet_id,
    with: exactlyOne(
      Schema.Struct({
        anyone_with_link: Schema.optionalKey(Schema.Literal(true)),
        domain: Schema.optionalKey(Schema.String),
        group: Schema.optionalKey(Schema.String),
        person: Schema.optionalKey(Schema.String),
      }),
      "person, group, domain and anyone_with_link"
    ).annotate({
      description:
        "Exactly one of person (an email), group (a group's email), domain or anyone_with_link.",
    }),
  }).check(
    Schema.makeFilter(
      (input) =>
        input.role !== "owner" ||
        input.with.person !== undefined ||
        "only a person can be made owner"
    )
  ),
  output: Schema.Struct({ permission_id: Schema.NullOr(Schema.String) }),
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
    "Moves the spreadsheet to the trash, where Drive keeps it for 30 days, or takes it back out (File > Move to trash)."
  ),
  id: "google-sheets::spreadsheets::trash",
  input: Schema.Struct({
    account,
    restore: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "true takes it out of the trash.",
      })
    ),
    spreadsheet_id,
  }),
  output: Done,
});

export const importSpreadsheet = defineFunction({
  ...writes,
  description:
    "Makes a new Google Sheet from an xlsx, xls, ods, csv or tsv file, through the google-drive worker, which uploads it converted (up to 5 MB). Importing into an existing spreadsheet (into: new tab, replace, append, at a cell, as File > Import does) is not offered yet: it fails with NotOffered, which names the planned route.",
  error: Schema.Union([Failure, NotOffered]),
  id: "google-sheets::spreadsheets::import",
  input: Schema.Struct({
    account,
    base64: Schema.String.check(
      Schema.isPattern(
        /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u
      )
    ).annotate({
      description:
        "The file, standard base64 with its padding, on one line: no line breaks, no data: prefix.",
    }),
    content_type: Schema.Literals([
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.ms-excel",
      "application/vnd.oasis.opendocument.spreadsheet",
      "text/csv",
      "text/tab-separated-values",
    ]),
    folder_id: Schema.optionalKey(folder_id),
    into: Schema.optionalKey(
      Schema.Struct({
        cell: Schema.optionalKey(Cell),
        mode: Schema.Literals([
          "new-tab",
          "replace-spreadsheet",
          "replace-tab",
          "append-to-tab",
          "at-cell",
        ]),
        sheet_id: Schema.optionalKey(sheet_id),
        spreadsheet_id,
      }).annotate({
        description:
          "An existing spreadsheet to import into; left out, a new spreadsheet is made. replace-tab and append-to-tab need sheet_id, at-cell needs cell.",
      })
    ),
    title: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
  }),
  output: Schema.Struct({ spreadsheet_id: Schema.String, url: Schema.String }),
});

export const emailSpreadsheet = defineFunction({
  ...writes,
  ...refusing(
    "Emails the spreadsheet (File > Email): as an attachment, its content in the mail, or a note to its collaborators."
  ),
  id: "google-sheets::spreadsheets::email",
  input: Schema.Struct({
    account,
    format: Schema.optionalKey(
      Schema.Literals(["xlsx", "ods", "pdf", "csv", "tsv"]).annotate({
        description: "For an attachment.",
      })
    ),
    message: Schema.optionalKey(Schema.String),
    mode: Schema.Literals(["attachment", "inline", "collaborators"]),
    sheet_id: Schema.optionalKey(
      sheet_id.annotate({
        description:
          "The tab to send; csv and tsv are one tab, the first unless given.",
      })
    ),
    spreadsheet_id,
    subject: Schema.String,
    to: Schema.optionalKey(
      Schema.Array(Schema.String).check(Schema.isMinLength(1)).annotate({
        description: "Email addresses; not used for collaborators.",
      })
    ),
  }).check(
    Schema.makeFilter(
      (input) =>
        (input.mode === "attachment") === (input.format !== undefined) ||
        "format is given exactly for an attachment"
    ),
    Schema.makeFilter(
      (input) =>
        (input.mode === "collaborators") !== (input.to !== undefined) ||
        "to is given unless writing to the collaborators"
    )
  ),
  output: Done,
});

export const listVersions = defineFunction({
  ...reads,
  ...refusing(
    "Lists the spreadsheet's versions: when, and who made them (File > Version history)."
  ),
  id: "google-sheets::versions::list",
  input: Schema.Struct({ account, page_size, page_token, spreadsheet_id }),
  output: Schema.Struct({
    next_page_token,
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
    description:
      "Where it is, as Google gives it: Drive cannot turn a Sheets comment's anchor into a cell, so this is Google's own text. Null for a comment on the whole file.",
  }),
  author: Schema.String,
  created_at: Schema.String,
  id: Schema.String,
  quoted: Schema.NullOr(
    Schema.String.annotate({ description: "The cell content it was made on." })
  ),
  replies: Schema.Array(
    Schema.Struct({
      author: Schema.String,
      created_at: Schema.String,
      id: Schema.String,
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
    page_size,
    page_token,
    spreadsheet_id,
  }),
  output: Schema.Struct({ comments: Schema.Array(Comment), next_page_token }),
});

export const addComment = defineFunction({
  ...writes,
  ...refusing(
    "Comments on a cell or on the whole spreadsheet, replies, edits, resolves, reopens or deletes a comment (Insert > Comment)."
  ),
  id: "google-sheets::comments::add",
  input: Schema.Struct({
    account,
    action: exactlyOne(
      Schema.Struct({
        delete: Schema.optionalKey(
          Schema.Struct({
            comment_id: Schema.String,
            reply_id: Schema.optionalKey(Schema.String),
          })
        ),
        edit: Schema.optionalKey(
          Schema.Struct({
            comment_id: Schema.String,
            reply_id: Schema.optionalKey(Schema.String),
            text: Schema.String,
          })
        ),
        new: Schema.optionalKey(
          Schema.Struct({
            cell: Schema.optionalKey(
              Cell.annotate({
                description: "Left out: a comment on the whole spreadsheet.",
              })
            ),
            text: Schema.String,
          })
        ),
        reopen: Schema.optionalKey(
          Schema.Struct({ comment_id: Schema.String })
        ),
        reply: Schema.optionalKey(
          Schema.Struct({ comment_id: Schema.String, text: Schema.String })
        ),
        resolve: Schema.optionalKey(
          Schema.Struct({
            comment_id: Schema.String,
            text: Schema.optionalKey(Schema.String),
          })
        ),
      }),
      "new, reply, edit, resolve, reopen and delete"
    ),
    spreadsheet_id,
  }),
  output: Schema.Struct({ id: Schema.NullOr(Schema.String) }),
});

export const insertFileChip = defineFunction({
  ...writes,
  ...refusing(
    "Puts a smart chip for a Drive file in a cell, inside its text where an @ stands (type @ and the file's name)."
  ),
  id: "google-sheets::chips::insert-file",
  input: Schema.Struct({
    account,
    cell: Cell,
    file_url: Schema.String.check(Schema.isMaxLength(2000)).annotate({
      description:
        "The Drive file's link; Google writes only Drive files as chips.",
    }),
    spreadsheet_id,
    text: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "The cell's text with an @ where the chip goes; the chip alone unless given. Writing it replaces the cell's other chips.",
      })
    ),
  }),
  output: Done,
});
