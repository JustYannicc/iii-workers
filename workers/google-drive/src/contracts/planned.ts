// What a person can do in Drive that this worker cannot do yet: each is a function that refuses
// with NotOffered, naming why and the route planned for it, so the gap is visible to a caller.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect";
import type { WireSchema } from "iii-effect";

import { account, Email, FileId, Id } from "./common.ts";

/** Something a person can do in Drive that this function cannot do yet, and the route planned. */
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  reason: Schema.String,
  route: Schema.String,
}) {
  override get message() {
    return `${this.capability} is not possible yet: ${this.reason} Planned route: ${this.route}`;
  }
}

/** Why a capability waits, and the route that will serve it. */
export interface Plan {
  readonly capability: string;
  readonly reason: string;
  readonly route: string;
}

const BYTES = "connect passes on JSON and text only, not a file's bytes.";
const BYTES_ROUTE =
  "Drive's own API once connect carries bytes (its open change adds downloads and uploads).";
const SECOND_ORIGIN = (api: string, host: string) =>
  `${api} lives on ${host}, and connect sends a service's sign-in to one address only.`;
const BROWSER =
  "iii's browser worker driving drive.google.com in a profile where the account is signed in; a person signs in there once.";

const refusing = <I>(
  spec: {
    readonly id: string;
    readonly does: string;
    readonly write: boolean;
    readonly input: WireSchema<I>;
  } & Plan
) =>
  Object.assign(
    defineFunction({
      ...(spec.write ? writes : reads),
      description: `${spec.does} Not possible yet: ${spec.reason} It fails with NotOffered until then.`,
      error: NotOffered,
      id: spec.id,
      input: spec.input,
      output: Schema.Struct({}),
    }),
    {
      plan: {
        capability: spec.capability,
        reason: spec.reason,
        route: spec.route,
      } satisfies Plan,
    }
  );

export const downloadFile = refusing({
  capability: "Downloading a file",
  does: "Downloads a file of a Google Drive account as it is: a PDF, an image, an Office file, or a Google file exported as PDF or Office.",
  id: "google-drive::files::download",
  input: Schema.Struct({ account, id: FileId }),
  reason: BYTES,
  route: BYTES_ROUTE,
  write: false,
});

export const uploadFile = refusing({
  capability: "Uploading a file",
  does: "Uploads a file into a Google Drive account, or a new version of an existing one.",
  id: "google-drive::files::upload",
  input: Schema.Struct({
    account,
    base64: Schema.String,
    content_type: Schema.String,
    name: Schema.NonEmptyString,
    parent_id: Schema.optionalKey(Id),
    replace_id: Schema.optionalKey(FileId),
  }),
  reason: BYTES,
  route: BYTES_ROUTE,
  write: true,
});

export const downloadFolder = refusing({
  capability: "Downloading a folder as a zip",
  does: "Downloads a folder of a Google Drive account with everything in it, as one zip.",
  id: "google-drive::folders::download",
  input: Schema.Struct({ account, id: FileId }),
  reason: `Google's API has no zip of a folder, and ${BYTES}`,
  route:
    "download each file through Drive's API and zip them in the worker, once connect carries bytes.",
  write: false,
});

export const downloadRevision = refusing({
  capability: "Downloading an earlier version",
  does: "Downloads an earlier version of a file as it was.",
  id: "google-drive::revisions::download",
  input: Schema.Struct({ account, file_id: FileId, id: Id }),
  reason: BYTES,
  route: BYTES_ROUTE,
  write: false,
});

export const restoreRevision = refusing({
  capability: "Restoring an earlier version",
  does: "Makes an earlier version of a file the current one again.",
  id: "google-drive::revisions::restore",
  input: Schema.Struct({ account, file_id: FileId, id: Id }),
  reason:
    "Google's API cannot restore a version of a Google Doc, Sheet or Slides, and restoring any other file means uploading the old bytes again.",
  route: `for Google's own files, ${BROWSER} For other files, download the version and upload it as the new one, once connect carries bytes.`,
  write: true,
});

export const listActivity = refusing({
  capability: "Seeing a file's activity",
  does: "Lists who viewed, edited, moved, shared or commented on a file or a folder's files, and when.",
  id: "google-drive::activity::list",
  input: Schema.Struct({ account, file_id: Schema.optionalKey(FileId) }),
  reason: SECOND_ORIGIN(
    "Google's Drive Activity API",
    "driveactivity.googleapis.com"
  ),
  route:
    "the Drive Activity API (scope drive.activity.readonly), once connect lets a service reach a second address.",
  write: false,
});

export const listLabelDefinitions = refusing({
  capability: "Seeing and managing the labels a Workspace offers",
  does: "Lists the labels and fields a Google Workspace organization defines, to apply them with google-drive::labels::modify.",
  id: "google-drive::label-definitions::list",
  input: Schema.Struct({ account }),
  reason: SECOND_ORIGIN(
    "Google's Drive Labels API",
    "drivelabels.googleapis.com"
  ),
  route:
    "the Drive Labels API (scope drive.labels.readonly), once connect lets a service reach a second address.",
  write: false,
});

export const requestAccess = refusing({
  capability: "Requesting access to a file",
  does: "Asks the owner of a file the account cannot open for access to it.",
  id: "google-drive::access::request",
  input: Schema.Struct({
    account,
    file_id: FileId,
    message: Schema.optionalKey(Schema.String),
    role: Schema.optionalKey(
      Schema.Literals(["reader", "commenter", "writer"])
    ),
  }),
  reason:
    "Google's API lets an owner answer requests for access, not ask for it.",
  route: BROWSER,
  write: true,
});

export const blockUser = refusing({
  capability: "Blocking someone",
  does: "Blocks a person, so their files no longer reach the account and they cannot share with it.",
  id: "google-drive::users::block",
  input: Schema.Struct({ account, email: Email }),
  reason: "Google's API has no blocking.",
  route: BROWSER,
  write: true,
});

export const listSpam = refusing({
  capability: "Seeing Drive's spam",
  does: "Lists the files Drive moved to its spam view.",
  id: "google-drive::spam::list",
  input: Schema.Struct({ account }),
  reason: "Google's API does not show Drive's spam view.",
  route: BROWSER,
  write: false,
});

export const reportFile = refusing({
  capability: "Reporting a file as spam or abuse",
  does: "Reports a file shared with the account as spam or abuse, as Drive's Report does.",
  id: "google-drive::files::report",
  input: Schema.Struct({
    account,
    id: FileId,
    reason: Schema.Literals(["spam", "abuse"]),
  }),
  reason: "Google's API has no report.",
  route: BROWSER,
  write: true,
});

export const getSettings = refusing({
  capability: "Seeing Drive's settings",
  does: "Reads the account's Drive settings: converting uploads to Google formats, language, notifications, suggestions, offline use, density and theme.",
  id: "google-drive::settings::get",
  input: Schema.Struct({ account }),
  reason: "Google's API does not show Drive's settings.",
  route: BROWSER,
  write: false,
});

export const updateSettings = refusing({
  capability: "Changing Drive's settings",
  does: "Changes the account's Drive settings.",
  id: "google-drive::settings::update",
  input: Schema.Struct({
    account,
    convert_uploads: Schema.optionalKey(Schema.Boolean),
    notifications: Schema.optionalKey(Schema.Boolean),
  }),
  reason: "Google's API cannot change Drive's settings.",
  route: BROWSER,
  write: true,
});

export const listComputers = refusing({
  capability: "Seeing backed-up computers",
  does: "Lists the computers Drive for desktop backs up into the account, and their folders.",
  id: "google-drive::computers::list",
  input: Schema.Struct({ account }),
  reason: "Google's API does not show the Computers view.",
  route: BROWSER,
  write: false,
});

export const requestSignature = refusing({
  capability: "Requesting an eSignature",
  does: "Asks people to sign a PDF or a Google Doc with Drive's eSignature.",
  id: "google-drive::signatures::request",
  input: Schema.Struct({
    account,
    file_id: FileId,
    signers: Schema.Array(Email),
  }),
  reason: "Google's API has no eSignature.",
  route: BROWSER,
  write: true,
});

export const installApp = refusing({
  capability: "Connecting an app to Drive",
  does: "Installs an app from the Google Workspace Marketplace into Drive.",
  id: "google-drive::apps::install",
  input: Schema.Struct({ account, id: Schema.String }),
  reason: "Google's API lists connected apps but cannot connect one.",
  route: BROWSER,
  write: true,
});

export const createSite = refusing({
  capability: "Creating a Google Site, My Map or Apps Script project",
  does: "Creates a Google Site, a My Maps map or an Apps Script project in Drive.",
  id: "google-drive::files::create-app",
  input: Schema.Struct({
    account,
    name: Schema.NonEmptyString,
    parent_id: Schema.optionalKey(Id),
    type: Schema.Literals(["site", "map", "script"]),
  }),
  reason:
    "Google's API cannot create Sites or My Maps; Apps Script projects are made by the Apps Script API on script.googleapis.com, a second address.",
  route: `${BROWSER} For Apps Script, the Apps Script API once connect lets a service reach a second address.`,
  write: true,
});
