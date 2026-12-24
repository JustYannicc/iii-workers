// What a person does with a Google Doc beyond the editor that no worker on the engine does yet:
// who viewed it (the Drive Activity API, which the google-drive worker does not offer yet),
// emailing it (the gmail worker's drafts) and running its bound Apps Script. Each function has the
// input and output it will keep and fails with NotOffered until it calls the worker that will.
import { Schema } from "effect";
import { fitted, quoted, whole } from "google-suite/words";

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
      fitted(
        (most) =>
          `Email the Google Doc ${whole(input.document_title)} to ${input.to.map(whole).join(", ")} ${input.attach_as === undefined ? "as a link" : `as a ${input.attach_as} file`}${input.subject === undefined ? "" : `, subject ${quoted(input.subject, most)}`}${input.message === undefined ? "" : `, saying ${quoted(input.message, most)}`}`,
        input.account
      ),
    onBehalf: "sends",
    output: Done,
    reason:
      "The Docs API sends no mail; Gmail's API does, and attaching a file needs Drive's export.",
    route:
      "the gmail worker's drafts, with the document's link or its export from the Drive worker",
  });

export const documentActivity = readsLater({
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
      fitted(
        (most) =>
          `Run ${quoted(input.function, most)} of the Apps Script ${whole(input.script_id)} on the Google Doc ${whole(input.document_title)}${input.parameters === undefined ? "" : ` with ${quoted(JSON.stringify(input.parameters), most)}`}: it can do anything the script may do as this account`,
        input.account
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
