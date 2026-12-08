// What a person does with a Google Doc as a file in Drive: copying, renaming, moving, starring,
// trashing, its details, version history and activity, and its bound scripts. Google's Drive API
// (or Drive Activity's, Apps Script's) offers each; this worker reaches only docs.googleapis.com,
// one origin per service, so each function has the input and output it will keep and fails with
// NotOffered until it calls the worker that holds that API. Sharing and getting the document out
// are in planned-sharing.ts.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { Id } from "signalbox-connect/service";

import { account, documentId } from "./fields.ts";
import { Done, notOffered, refuse } from "./planned.ts";

const doc = { account, document_id: documentId };

// The Drive worker is drive on the engine today and becomes google-drive; the functions named are
// google-drive's, with drive's name where drive has it already.
const inDrive = (method: string, func: string) =>
  `the Drive API's ${method}, through the Drive worker's ${func}`;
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
  route: inDrive(
    "files.update, or files.create for a shortcut",
    "google-drive::files::update, or google-drive::files::create for a shortcut"
  ),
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
  route: inDrive("files.update (trashed)", "google-drive::files::update"),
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
  route: inDrive("files.get", "files::get (drive::files::get today)"),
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
  copyDocument,
  renameDocument,
  moveDocument,
  starDocument,
  trashDocument,
  listVersions,
  documentDetails,
  documentActivity,
  runExtension,
] as const;

/** Their handlers: each fails with NotOffered. */
export const fileRefusals = [
  refuse(copyDocument),
  refuse(renameDocument),
  refuse(moveDocument),
  refuse(starDocument),
  refuse(trashDocument),
  refuse(listVersions),
  refuse(documentDetails),
  refuse(documentActivity),
  refuse(runExtension),
] as const;
