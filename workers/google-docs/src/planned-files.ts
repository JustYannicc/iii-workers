// What a person does with a Google Doc beyond the editor that no worker on the engine does yet:
// who viewed it (the Drive Activity API, which the google-drive worker does not offer yet),
// emailing it (the gmail worker's drafts) and running its bound Apps Script. Each function has the
// input and output it will keep and fails with NotOffered until it calls the worker that will.
import { Schema } from "effect";
import {
  addressList,
  approvalLine,
  cut,
  cutName,
  exact,
  line,
  nothing,
  own,
} from "person-approval/line";

import { account, documentId, documentTitle } from "./fields.ts";
import { asksLater, Done, readsLater } from "./planned.ts";

const doc = { account, document_id: documentId };

const email = Schema.String.check(Schema.isPattern(/^[^@\s]+@[^@\s]+$/u));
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

export const { contract: emailDocument, describe: describeEmailDocument } =
  asksLater({
    title: "Email a document (not offered)",
    capability: "File > Email > Email collaborators, Email this file",
    id: "google-docs::documents::email",
    input: Schema.Struct({
      ...doc,
      document_title: documentTitle,
      attach_as: Schema.optionalKey(
        Format.annotate({
          description: "Attach it in this format; a link unless given.",
        })
      ),
      message: Schema.optionalKey(Schema.String),
      subject: Schema.optionalKey(Schema.String),
      to: Schema.Array(email).check(Schema.isMinLength(1)),
    }),
    line: (input) =>
      approvalLine(
        line`Email the Google Doc ${exact(input.document_title)} to ${addressList(input.to)} ${input.attach_as === undefined ? line`as a link` : line`as a ${own(input.attach_as)} file`}${input.subject === undefined ? nothing : line`, subject ${cut(input.subject)}`}${input.message === undefined ? nothing : line`, saying ${cut(input.message)}`}`,
        { account: input.account }
      ),
    onBehalf: "sends",
    output: Done,
    reason:
      "The Docs API sends no mail; Gmail's API does, and attaching a file needs Drive's export.",
    route:
      "the gmail worker's drafts, with the document's link or its export from the Drive worker",
  });

export const documentActivity = readsLater({
  title: "Show who viewed it (not offered)",
  capability: "Tools > Activity dashboard: who viewed and when",
  id: "google-docs::documents::activity",
  input: Schema.Struct(doc),
  output: Schema.Struct({
    viewers: Schema.Array(
      Schema.Struct({ last_viewed_at: Schema.String, name: Schema.String })
    ),
  }),
  reason:
    "The Docs API has no views; the Drive Activity API has them, under another address.",
  route:
    "the Drive Activity API, through the Drive worker's google-drive::activity::list",
});

export const { contract: runExtension, describe: describeRunExtension } =
  asksLater({
    title: "Run an extension (not offered)",
    capability: "Extensions: run an Apps Script function bound to the document",
    id: "google-docs::extensions::run",
    input: Schema.Struct({
      ...doc,
      document_title: documentTitle,
      function: Schema.String,
      parameters: Schema.optionalKey(Schema.Array(Schema.Unknown)),
      script_id: Schema.String,
    }),
    line: (input) =>
      approvalLine(
        line`Run ${cutName(input.function)} of the Apps Script ${exact(input.script_id)} on the Google Doc ${exact(input.document_title)}${input.parameters === undefined ? nothing : line` with ${cut(JSON.stringify(input.parameters))}`}: it can do anything the script may do as this account`,
        { account: input.account }
      ),
    onBehalf: "administers",
    output: Schema.Struct({ result: Schema.Unknown }),
    reason:
      "The Docs API runs no scripts; the Apps Script API does (scripts.run), under another address.",
    route: "the Apps Script API, through a worker of its own",
  });

/** Every file-route function, for the worker to serve. */
export const fileGaps = [
  emailDocument,
  documentActivity,
  runExtension,
] as const;
