// What a person does with a Google Doc beyond the editor that no worker on the engine does yet:
// who viewed it (the Drive Activity API, which the google-drive worker does not offer yet),
// emailing it (the gmail worker's drafts) and running its bound Apps Script. Each function has the
// input and output it will keep and fails with NotOffered until it calls the worker that will.
import { Schema } from "effect";
import { reads, writes } from "google-suite";

import { account, documentId } from "./fields.ts";
import { Done, notOffered, refuse } from "./planned.ts";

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
  route:
    "the Drive Activity API, through the Drive worker's google-drive::activity::list",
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
  emailDocument,
  documentActivity,
  runExtension,
] as const;

/** Their handlers: each fails with NotOffered. */
export const fileRefusals = [
  refuse(emailDocument),
  refuse(documentActivity),
  refuse(runExtension),
] as const;
