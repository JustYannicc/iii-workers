import { Id } from "connect/service";
// A spreadsheet as a file in Drive: copying, sharing, moving, trashing, importing, emailing, its
// versions and its comments. Google's Drive API does most of these, so google-drive's functions do
// them; each of these fails with NotOffered naming the one, and takes the inputs it will keep. A new
// spreadsheet from a file is made through google-drive.
import { Schema } from "effect";
import { Base64 } from "google-drive/contracts";
import { reads } from "google-suite";
import { change, refused, IN_TRASH } from "google-suite/asking";
import { defineFunction } from "iii-effect/contract";
import {
  addressList,
  address,
  approvalLine,
  cut,
  exact,
  line,
  nothing,
  own,
} from "person-approval/line";

import { Done, NotOffered, refusing } from "./routes.ts";
import { account, Failure, Range, sheet_id, spreadsheet_id } from "./shared.ts";

/** What google-drive reads through before it makes a Google Sheet of it, and nothing else. */
const READ_THROUGH: ReadonlySet<string> = new Set([
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/csv",
  "text/tab-separated-values",
]);

const folder_id = Id.annotate({
  description:
    "A Drive folder's id, of one that is not shared; root is My Drive.",
});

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

export const { contract: copySpreadsheet, describe: describeCopySpreadsheet } =
  refused({
    title: "Copy a spreadsheet (not offered)",
    ...refusing("Makes a copy of the spreadsheet (File > Make a copy)."),
    id: "google-sheets::spreadsheets::copy",
    input: Schema.Struct({
      account,
      folder_id: Schema.optionalKey(folder_id),
      spreadsheet_id,
      title: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
    }),
    output: Schema.Struct({
      spreadsheet_id: Schema.String,
      url: Schema.String,
    }),
    line: (input) =>
      approvalLine(
        line`Copy the Google Sheet with the id ${exact(input.spreadsheet_id)}, with the form it collects answers from, if any${input.title === undefined ? nothing : line`, as ${exact(input.title)}`}${input.folder_id === undefined ? nothing : line`, into the folder with the id ${exact(input.folder_id)}`}`,
        { account: input.account }
      ),
    onBehalf: "sends",
    refuses:
      "Drive's API does this, at www.googleapis.com with Drive's scopes, which google-sheets does not hold.",
  });

export const {
  contract: shareSpreadsheet,
  describe: describeShareSpreadsheet,
} = refused({
  title: "Share a spreadsheet (not offered)",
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
  line: (input) => {
    const { with: to } = input;
    // Exactly one is given.
    const named = to.person ?? to.group ?? to.domain;
    const whom =
      named === undefined ? line`ANYONE who has the link` : address(named);
    const said =
      input.message === undefined
        ? nothing
        : line`, saying ${cut(input.message)}`;
    return approvalLine(
      line`Make ${whom} ${input.role === "none" ? line`lose access to` : line`${own(input.role)} of`} the Google Sheet with the id ${exact(input.spreadsheet_id)}${input.expires_at === undefined ? nothing : line` until ${exact(input.expires_at)}`}${input.allow_discovery === true ? line`, found by search` : nothing}${input.notify === false ? line`, without an email` : nothing}${said}`,
      { account: input.account }
    );
  },
  onBehalf: "sends",
  refuses:
    "Drive's API does this, at www.googleapis.com with Drive's scopes, which google-sheets does not hold.",
});

export const moveSpreadsheet = change({
  title: "Move a spreadsheet (not offered)",
  ...refusing("Moves the spreadsheet to a Drive folder (File > Move)."),
  id: "google-sheets::spreadsheets::move",
  input: Schema.Struct({ account, folder_id, spreadsheet_id }),
  output: Done,
  refuses:
    "Drive's API does this, at www.googleapis.com with Drive's scopes, which google-sheets does not hold.",
});

export const trashSpreadsheet = change({
  title: "Put it in the trash (not offered)",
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
  keeps: IN_TRASH,
  output: Done,
  refuses:
    "Drive's API does this, at www.googleapis.com with Drive's scopes, which google-sheets does not hold.",
});

export const importSpreadsheet = change({
  title: "Import data into a spreadsheet",
  description:
    "Makes a new Google Sheet, which only the account can open, from a csv or tsv file in UTF-8 without a function in it, or an Excel workbook (xlsx) whose formulas reach no address, through the google-drive worker, which reads it through and uploads it converted (up to 5 MB). A table with a function, a workbook with a formula such as IMAGE, macros, connections or a pivot table, and an xls or ods file are refused, since a formula in one may fetch an address as soon as the sheet exists: upload the file as it is with google-drive::files::upload, then make it a Google Sheet with google-drive::files::copy-any and convert_to spreadsheet, which asks the person. Importing into an existing spreadsheet (into: new tab, replace, append, at a cell, as File > Import does) is not offered yet: it fails with NotOffered, which names the planned route.",
  error: Schema.Union([Failure, NotOffered]),
  id: "google-sheets::spreadsheets::import",
  input: Schema.Struct({
    account,
    base64: Base64.annotate({
      description:
        "The file, standard base64 with its padding, on one line: no line breaks, no data: prefix.",
    }),
    content_type: Schema.String.check(
      Schema.makeFilter(
        (type) =>
          READ_THROUGH.has(type) ||
          "only csv, tsv and xlsx files, by their types: a formula in any other file may fetch an address and is not looked for. Upload the file with google-drive::files::upload, then make it a Google Sheet with google-drive::files::copy-any, which needs the person's approval"
      )
    ).annotate({
      description:
        "text/csv, text/tab-separated-values or application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.",
    }),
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

export const {
  contract: emailSpreadsheet,
  describe: describeEmailSpreadsheet,
} = refused({
  title: "Email a spreadsheet (not offered)",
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
  line: (input) =>
    approvalLine(
      line`Email the Google Sheet with the id ${exact(input.spreadsheet_id)}${input.sheet_id === undefined ? nothing : line`, tab ${input.sheet_id},`} (${own(input.format ?? input.mode)}) to ${input.to === undefined ? line`everyone it is shared with` : addressList(input.to)}: ${cut(input.subject)}${input.message === undefined ? nothing : line`, ${cut(input.message)}`}`,
      { account: input.account }
    ),
  onBehalf: "sends",
  refuses:
    "The mail is Gmail's, which google-sheets does not send, and a note to collaborators has no API.",
});

export const listVersions = defineFunction({
  title: "List versions (not offered)",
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
  title: "List comments (not offered)",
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

const CommentAction = Schema.Struct({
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
  reopen: Schema.optionalKey(Schema.Struct({ comment_id: Schema.String })),
  reply: Schema.optionalKey(
    Schema.Struct({ comment_id: Schema.String, text: Schema.String })
  ),
  resolve: Schema.optionalKey(
    Schema.Struct({
      comment_id: Schema.String,
      text: Schema.optionalKey(Schema.String),
    })
  ),
});
const a = (id: string, reply?: string) =>
  reply === undefined
    ? line`the comment ${exact(id)}`
    : line`the reply ${exact(reply)} to the comment ${exact(id)}`;
/** What a call does to a comment; exactly one of them is given. */
const commenting = (action: typeof CommentAction.Type) => {
  const { delete: gone, edit, new: made, reopen, reply, resolve } = action;
  const does = [
    gone && line`Delete for good ${a(gone.comment_id, gone.reply_id)}`,
    edit &&
      line`Change ${a(edit.comment_id, edit.reply_id)} to say ${cut(edit.text)}`,
    made &&
      line`Comment ${cut(made.text)} on ${made.cell === undefined ? line`the whole file` : line`the cell ${exact(made.cell)}`}`,
    reopen && line`Reopen ${a(reopen.comment_id)}`,
    reply && line`Reply ${cut(reply.text)} to ${a(reply.comment_id)}`,
    resolve &&
      line`Resolve ${a(resolve.comment_id)}${resolve.text === undefined ? nothing : line` with ${cut(resolve.text)}`}`,
  ];
  return does.find((each) => each !== undefined) ?? nothing;
};

export const { contract: addComment, describe: describeAddComment } = refused({
  title: "Write a comment (not offered)",
  ...refusing(
    "Comments on a cell or on the whole spreadsheet, replies, edits, resolves, reopens or deletes a comment (Insert > Comment)."
  ),
  id: "google-sheets::comments::add",
  input: Schema.Struct({
    account,
    action: exactlyOne(
      CommentAction,
      "new, reply, edit, resolve, reopen and delete"
    ),
    spreadsheet_id,
  }),
  output: Schema.Struct({ id: Schema.NullOr(Schema.String) }),
  line: (input) =>
    approvalLine(
      line`${commenting(input.action)} in the Google Sheet with the id ${exact(input.spreadsheet_id)}`,
      { account: input.account }
    ),
  onBehalf: "sends",
  refuses:
    "Drive's API does this, at www.googleapis.com with Drive's scopes, which google-sheets does not hold. Drive's comments on a spreadsheet are on the whole file: Drive cannot put one on a cell.",
});

export const insertFileChip = change({
  title: "Insert a link to a file (not offered)",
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
  refuses:
    "The Sheets API writes file chips (updateCells chipRuns) only with a Drive scope, which this worker does not ask for; asking for one later makes every account sign in again.",
});
