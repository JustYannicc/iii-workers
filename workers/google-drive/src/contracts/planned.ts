// What a person can do in Drive that Google's API does not offer. Each has its function already,
// under the name it will keep and with the input and output it will have, so the gap is visible
// and a caller's code does not change the day its route lands: today it fails with NotOffered,
// naming why and the route planned. When a route is built, only the handler changes.
import { Schema } from "effect";
import { reads } from "google-suite";
import { change } from "google-suite/asking";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  Failure,
  FileId,
  Id,
  NextPage,
  PageInput,
  Person,
  RFC3339,
} from "./common.ts";
import { File } from "./files.ts";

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

export const SECOND_ORIGIN = (api: string, host: string) =>
  `${api} lives on ${host}, and connect sends a service's sign-in to one address only.`;
export const BROWSER =
  "iii's browser worker driving drive.google.com in a browser profile where the account is signed in; a person signs in there once and agrees to agents acting through it.";

export const Done = Schema.Struct({ done: Schema.Boolean });

const Refusal = Schema.Union([Failure, NotOffered]);

/** The plan of each function here, by its id, for the handler that refuses. */
export const PLANS = new Map<string, Plan>();

/** What each says of itself, its plan kept for the handler that refuses. */
export const planned = (id: string, does: string, plan: Plan) => {
  PLANS.set(id, plan);
  return {
    description: `${does} Not possible yet: ${plan.reason} It fails with NotOffered, naming the planned route.`,
    error: Refusal,
    id,
  };
};

export const downloadFolder = defineFunction({
  title: "Download a folder (not offered)",
  ...reads,
  ...planned(
    "google-drive::folders::download",
    "Downloads a folder of a Google Drive account with everything in it, as one zip, Google files exported as Office files.",
    {
      capability: "Downloading a folder as a zip",
      reason:
        "Google's API has no zip of a folder, and the worker does not zip files yet.",
      route:
        "list the folder, download each file through google-drive::files::download, and zip them in the worker; each file within connect's answer size.",
    }
  ),
  input: Schema.Struct({ account, id: FileId }),
  output: Schema.Struct({
    base64: Schema.String,
    files: Schema.Int.annotate({
      description: "How many files the zip holds.",
    }),
    name: Schema.String,
    skipped: Schema.Array(
      Schema.Struct({ id: Schema.String, reason: Schema.String })
    ),
  }),
});

export const listActivity = defineFunction({
  title: "See what happened to a file",
  ...reads,
  ...planned(
    "google-drive::activity::list",
    "Lists who viewed, edited, created, moved, renamed, shared, commented on or deleted a file, or anything in a folder or the whole Drive, newest first.",
    {
      capability: "Seeing activity",
      reason: SECOND_ORIGIN(
        "Google's Drive Activity API",
        "driveactivity.googleapis.com"
      ),
      route:
        "the Drive Activity API (scope drive.activity.readonly), once connect lets a service reach a second address.",
    }
  ),
  input: Schema.Struct({
    account,
    file_id: Schema.optionalKey(
      FileId.annotate({
        description: "One file; leave out for the whole Drive.",
      })
    ),
    folder_id: Schema.optionalKey(
      Id.annotate({
        description: "Everything in this folder, at any depth.",
      })
    ),
    kinds: Schema.optionalKey(
      Schema.Array(
        Schema.Literals([
          "create",
          "edit",
          "move",
          "rename",
          "delete",
          "restore",
          "permission_change",
          "comment",
        ])
      )
    ),
    since: Schema.optionalKey(RFC3339),
    ...PageInput(100, "50"),
  }).check(
    Schema.makeFilter((ask) =>
      ask.file_id !== undefined && ask.folder_id !== undefined
        ? "Give file_id or folder_id, not both: Drive's activity is of one item or of what is under one folder."
        : undefined
    )
  ),
  output: Schema.Struct({
    activities: Schema.Array(
      Schema.Struct({
        actors: Schema.Array(Person),
        file_ids: Schema.Array(Schema.String),
        kind: Schema.String,
        time: Schema.String,
      })
    ),
    next_page_token: NextPage,
  }),
});

export const listLabelDefinitions = defineFunction({
  title: "List the labels on offer",
  ...reads,
  ...planned(
    "google-drive::label-definitions::list",
    "Lists the labels a Google Workspace organization offers, with their fields and choices, to apply with google-drive::labels::modify.",
    {
      capability: "Seeing the labels a Workspace offers",
      reason: SECOND_ORIGIN(
        "Google's Drive Labels API",
        "drivelabels.googleapis.com"
      ),
      route:
        "the Drive Labels API (scope drive.labels.readonly), once connect lets a service reach a second address.",
    }
  ),
  input: Schema.Struct({
    account,
    include_disabled: Schema.optionalKey(Schema.Boolean),
    ...PageInput(200, "50"),
  }),
  output: Schema.Struct({
    labels: Schema.Array(
      Schema.Struct({
        fields: Schema.Array(
          Schema.Struct({
            choices: Schema.Array(
              Schema.Struct({ id: Schema.String, name: Schema.String })
            ),
            id: Schema.String,
            name: Schema.String,
            type: Schema.String,
          })
        ),
        id: Schema.String,
        name: Schema.String,
      })
    ),
    next_page_token: NextPage,
  }),
});

export const createAppFile = change({
  title: "Create a file of an app (not offered)",
  ...planned(
    "google-drive::files::create-app",
    "Creates a Google Site, a My Maps map or an Apps Script project in a Google Drive account.",
    {
      capability: "Creating a Google Site, My Map or Apps Script project",
      reason:
        "Google's API cannot create Sites or My Maps; Apps Script projects are made by the Apps Script API on script.googleapis.com, a second address.",
      route: `${BROWSER} For Apps Script, the Apps Script API once connect lets a service reach a second address.`,
    }
  ),
  refuses:
    "Google's API cannot create Sites or My Maps; Apps Script projects are made by the Apps Script API on script.googleapis.com, a second address.",
  input: Schema.Struct({
    account,
    name: Schema.NonEmptyString,
    parent_id: Schema.optionalKey(
      Id.annotate({
        description:
          "The folder to put it in, one that is not shared; My Drive's root unless given.",
      })
    ),
    type: Schema.Literals(["site", "map", "script"]),
  }),
  output: File,
});
