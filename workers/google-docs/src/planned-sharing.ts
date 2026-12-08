// What a person does to share a Google Doc or get it out: sharing, publishing, approvals,
// downloading in another format, emailing. Drive's and Gmail's APIs offer each; this worker reaches
// only docs.googleapis.com, so each function has the input and output it will keep and fails with
// NotOffered until it calls the worker that holds that API.
import { Schema } from "effect";
import { reads, writes } from "google-suite";

import { account, documentId } from "./fields.ts";
import { Done, notOffered, refuse } from "./planned.ts";

const doc = { account, document_id: documentId };
const email = Schema.String.check(Schema.isPattern(/^[^@\s]+@[^@\s]+$/u));

// The Drive worker is drive on the engine today and becomes google-drive; the functions named are
// google-drive's, with drive's name where drive has it already.
const inDrive = (method: string, func: string) =>
  `the Drive API's ${method}, through the Drive worker's ${func}`;
const outside = (method: string) =>
  `The Docs API has no ${method}; Drive's API does, under another address than this worker's.`;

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
    transfer_ownership: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Needed, as true, with role owner.",
      })
    ),
    type: Schema.optionalKey(
      Schema.Literals(["user", "group", "domain", "anyone"]).annotate({
        description: "user unless given.",
      })
    ),
  }).check(
    Schema.makeFilter(
      (input: {
        readonly type?: string;
        readonly email?: string;
        readonly domain?: string;
        readonly role: string;
        readonly transfer_ownership?: boolean;
      }) => {
        const type = input.type ?? "user";
        if (
          (type === "user" || type === "group") !==
          (input.email !== undefined)
        ) {
          return "email goes with type user or group, and only with them";
        }
        if ((type === "domain") !== (input.domain !== undefined)) {
          return "domain goes with type domain, and only with it";
        }
        return (
          (input.role === "owner") === (input.transfer_ownership === true) ||
          "role owner needs transfer_ownership true, and only it"
        );
      }
    )
  ),
  mark: writes,
  output: Schema.Struct({ permission_id: Schema.String }),
  reason: outside("sharing"),
  route: inDrive("permissions.create", "google-drive::permissions::create"),
});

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
    "the gmail worker's drafts, with the document's link or its export from the Drive worker",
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
    "files::read for text and files::download for the other formats (drive::files::read and drive::files::download today)"
  ),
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
    "google-drive::revisions::update"
  ),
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
  route: inDrive("approvals", "google-drive::approvals::start"),
});

/** Every sharing-route function. */
export const sharingGaps = [
  shareDocument,
  emailDocument,
  exportDocument,
  publishDocument,
  requestApproval,
] as const;

/** Their handlers: each fails with NotOffered. */
export const sharingRefusals = [
  refuse(shareDocument),
  refuse(emailDocument),
  refuse(exportDocument),
  refuse(publishDocument),
  refuse(requestApproval),
] as const;
