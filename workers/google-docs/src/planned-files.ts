// What a person does with a Google Doc as a file: copying, renaming, moving, sharing, version
// history, publishing, downloading, emailing. Google's Drive API (or Gmail's, Drive Activity's,
// Apps Script's) offers each; this worker reaches only docs.googleapis.com, one origin per
// service, so each function has the input and output it will keep and fails with NotOffered until
// it calls the worker that holds that API.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { Id } from "signalbox-connect/service";

import { account, documentId } from "./fields.ts";
import { Done, notOffered, refuse } from "./planned.ts";

const doc = { account, document_id: documentId };
const email = Schema.String.check(Schema.isPattern(/^[^@\s]+@[^@\s]+$/u));

const inDrive = (method: string, func: string) =>
  `the Drive API's ${method}, through the google-drive worker's ${func}`;
const outside = (method: string) =>
  `The Docs API has no ${method}; Drive's API does, under another address than this worker's.`;

export const copyDocument = notOffered({
  capability: "File > Make a copy, and a new document from a template",
  id: "google-docs::documents::copy",
  input: Schema.Struct({
    ...doc,
    folder_id: Schema.optionalKey(
      Id.annotate({
        description: "The copy's folder; the original's unless given.",
      })
    ),
    title: Schema.optionalKey(Schema.String),
  }),
  mark: writes,
  output: Schema.Struct({
    document_id: Schema.String,
    web_link: Schema.String,
  }),
  reason: outside("copy"),
  route: inDrive("files.copy", "google-drive::files::copy"),
});

export const renameDocument = notOffered({
  capability: "File > Rename",
  id: "google-docs::documents::rename",
  input: Schema.Struct({
    ...doc,
    title: Schema.String.check(Schema.isMinLength(1)),
  }),
  mark: writes,
  output: Done,
  reason: outside("rename"),
  route: inDrive("files.update", "google-drive::files::update"),
});

export const moveDocument = notOffered({
  capability: "File > Move, Add shortcut to Drive",
  id: "google-docs::documents::move",
  input: Schema.Struct({
    ...doc,
    folder_id: Id,
    shortcut: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Add a shortcut there instead of moving it.",
      })
    ),
  }),
  mark: writes,
  output: Done,
  reason: outside("folders"),
  route: inDrive("files.update and shortcuts", "google-drive::files::move"),
});

export const starDocument = notOffered({
  capability: "Star",
  id: "google-docs::documents::star",
  input: Schema.Struct({ ...doc, starred: Schema.Boolean }),
  mark: writes,
  output: Done,
  reason: outside("stars"),
  route: inDrive("files.update", "google-drive::files::update"),
});

export const trashDocument = notOffered({
  capability: "File > Move to trash, and restoring from the trash",
  id: "google-docs::documents::trash",
  input: Schema.Struct({
    ...doc,
    restore: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Take it out of the trash instead.",
      })
    ),
  }),
  mark: writes,
  output: Done,
  reason: outside("trash"),
  route: inDrive("files.update (trashed)", "google-drive::files::trash"),
});

export const shareDocument = notOffered({
  capability:
    "Share: people and groups, general access, transferring ownership",
  id: "google-docs::documents::share",
  input: Schema.Struct({
    ...doc,
    domain: Schema.optionalKey(Schema.String),
    email: Schema.optionalKey(email),
    message: Schema.optionalKey(Schema.String),
    notify: Schema.optionalKey(Schema.Boolean),
    role: Schema.Literals(["reader", "commenter", "writer", "owner"]),
    type: Schema.optionalKey(
      Schema.Literals(["user", "group", "domain", "anyone"]).annotate({
        description: "user unless given.",
      })
    ),
  }),
  mark: writes,
  output: Schema.Struct({ permission_id: Schema.String }),
  reason: outside("sharing"),
  route: inDrive("permissions.create", "google-drive::permissions::create"),
});

const Format = Schema.Literals([
  "txt",
  "html",
  "md",
  "pdf",
  "docx",
  "odt",
  "rtf",
  "epub",
]);

export const emailDocument = notOffered({
  capability: "File > Email > Email collaborators, Email this file",
  id: "google-docs::documents::email",
  input: Schema.Struct({
    ...doc,
    attach_as: Schema.optionalKey(
      Format.annotate({
        description: "Attach it in this format; a link unless given.",
      })
    ),
    message: Schema.optionalKey(Schema.String),
    subject: Schema.optionalKey(Schema.String),
    to: Schema.Array(email).check(Schema.isMinLength(1)),
  }),
  mark: writes,
  output: Done,
  reason:
    "The Docs API sends no mail; Gmail's API does, and attaching a file needs Drive's export.",
  route:
    "the gmail worker's drafts, with the document's link or its export from the google-drive worker",
});

export const exportDocument = notOffered({
  capability:
    "File > Download as .txt, .html, Markdown, .pdf, .docx, .odt, .rtf or .epub; File > Print",
  id: "google-docs::documents::export",
  input: Schema.Struct({ ...doc, format: Format }),
  mark: reads,
  output: Schema.Struct({
    base64: Schema.NullOr(Schema.String).annotate({
      description: "The file, for a format that is not text.",
    }),
    content_type: Schema.String,
    text: Schema.NullOr(Schema.String).annotate({
      description: "The file, for txt, html and md.",
    }),
  }),
  reason: outside("export"),
  route: inDrive(
    "files.export",
    "google-drive::files::read for text, and its download once connect carries bytes"
  ),
});

export const listVersions = notOffered({
  capability: "File > Version history > See version history",
  id: "google-docs::versions::list",
  input: Schema.Struct(doc),
  mark: reads,
  output: Schema.Struct({
    versions: Schema.Array(
      Schema.Struct({
        kept_forever: Schema.Boolean,
        modified_at: Schema.String,
        modified_by: Schema.NullOr(Schema.String),
        revision_id: Schema.String,
      })
    ),
  }),
  reason: outside("version history"),
  route: inDrive("revisions.list", "google-drive::revisions::list"),
});

export const publishDocument = notOffered({
  capability: "File > Share > Publish to web",
  id: "google-docs::documents::publish",
  input: Schema.Struct({ ...doc, published: Schema.Boolean }),
  mark: writes,
  output: Schema.Struct({
    published: Schema.Boolean,
    web_link: Schema.NullOr(Schema.String),
  }),
  reason: outside("publishing"),
  route: inDrive(
    "revisions.update (published)",
    "google-drive::revisions::publish"
  ),
});

export const documentDetails = notOffered({
  capability: "File > Details: owner, location, created, modified",
  id: "google-docs::documents::details",
  input: Schema.Struct(doc),
  mark: reads,
  output: Schema.Struct({
    created_at: Schema.String,
    folder_ids: Schema.Array(Schema.String),
    modified_at: Schema.String,
    owners: Schema.Array(Schema.String),
    title: Schema.String,
  }),
  reason: outside("file details"),
  route: inDrive("files.get", "google-drive::files::get"),
});

export const documentActivity = notOffered({
  capability: "Tools > Activity dashboard: who viewed and when",
  id: "google-docs::documents::activity",
  input: Schema.Struct(doc),
  mark: reads,
  output: Schema.Struct({
    viewers: Schema.Array(
      Schema.Struct({ last_viewed_at: Schema.String, name: Schema.String })
    ),
  }),
  reason:
    "The Docs API has no views; the Drive Activity API has them, under another address.",
  route: "the Drive Activity API, through the google-drive worker",
});

export const requestApproval = notOffered({
  capability: "File > Approvals",
  id: "google-docs::approvals::request",
  input: Schema.Struct({
    ...doc,
    due_at: Schema.optionalKey(Schema.String),
    message: Schema.optionalKey(Schema.String),
    reviewers: Schema.Array(email).check(Schema.isMinLength(1)),
  }),
  mark: writes,
  output: Schema.Struct({ approval_id: Schema.String }),
  reason: outside("approvals"),
  route: inDrive("approvals", "google-drive::approvals::request"),
});

export const runExtension = notOffered({
  capability: "Extensions: run an Apps Script function bound to the document",
  id: "google-docs::extensions::run",
  input: Schema.Struct({
    ...doc,
    function: Schema.String,
    parameters: Schema.optionalKey(Schema.Array(Schema.Unknown)),
    script_id: Schema.String,
  }),
  mark: writes,
  output: Schema.Struct({ result: Schema.Unknown }),
  reason:
    "The Docs API runs no scripts; the Apps Script API does (scripts.run), under another address.",
  route: "the Apps Script API, through a worker of its own",
});

/** Every file-route function, for the worker to serve. */
export const fileGaps = [
  copyDocument,
  renameDocument,
  moveDocument,
  starDocument,
  trashDocument,
  shareDocument,
  emailDocument,
  exportDocument,
  listVersions,
  publishDocument,
  documentDetails,
  documentActivity,
  requestApproval,
  runExtension,
] as const;

/** Their handlers: each fails with NotOffered. */
export const fileRefusals = [
  refuse(copyDocument),
  refuse(renameDocument),
  refuse(moveDocument),
  refuse(starDocument),
  refuse(trashDocument),
  refuse(shareDocument),
  refuse(emailDocument),
  refuse(exportDocument),
  refuse(listVersions),
  refuse(publishDocument),
  refuse(documentDetails),
  refuse(documentActivity),
  refuse(requestApproval),
  refuse(runExtension),
] as const;
