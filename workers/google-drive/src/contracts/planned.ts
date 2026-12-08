// What a person can do in Drive that Google's API does not offer. Each has its function already,
// under the name it will keep and with the input and output it will have, so the gap is visible
// and a caller's code does not change the day its route lands: today it fails with NotOffered,
// naming why and the route planned. When a route is built, only the handler changes.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect";

import {
  account,
  Email,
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

const SECOND_ORIGIN = (api: string, host: string) =>
  `${api} lives on ${host}, and connect sends a service's sign-in to one address only.`;
const BROWSER =
  "iii's browser worker driving drive.google.com in a browser profile where the account is signed in; a person signs in there once and agrees to agents acting through it.";

const Done = Schema.Struct({ done: Schema.Boolean });

const Refusal = Schema.Union([Failure, NotOffered]);

/** The parts every refusing contract shares, and the plan its handler refuses with. */
const refusing = (does: string, plan: Plan) => ({ does, plan });

/** A contract made from `make`, with its plan attached for the handler that refuses. */
const planned = <C extends object>(
  { does, plan }: ReturnType<typeof refusing>,
  make: (parts: { description: string; error: typeof Refusal }) => C
) =>
  Object.assign(
    make({
      description: `${does} Not possible yet: ${plan.reason} It fails with NotOffered, naming the planned route.`,
      error: Refusal,
    }),
    { plan }
  );

export const downloadFolder = planned(
  refusing(
    "Downloads a folder of a Google Drive account with everything in it, as one zip, Google files exported as Office files.",
    {
      capability: "Downloading a folder as a zip",
      reason:
        "Google's API has no zip of a folder, and the worker does not zip files yet.",
      route:
        "list the folder, download each file through google-drive::files::download, and zip them in the worker; each file within connect's answer size.",
    }
  ),
  (parts) =>
    defineFunction({
      ...reads,
      ...parts,
      id: "google-drive::folders::download",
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
    })
);

export const listActivity = planned(
  refusing(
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
  (parts) =>
    defineFunction({
      ...reads,
      ...parts,
      id: "google-drive::activity::list",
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
      }),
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
    })
);

export const listLabelDefinitions = planned(
  refusing(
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
  (parts) =>
    defineFunction({
      ...reads,
      ...parts,
      id: "google-drive::label-definitions::list",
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
    })
);

export const createAppFile = planned(
  refusing(
    "Creates a Google Site, a My Maps map or an Apps Script project in a Google Drive account.",
    {
      capability: "Creating a Google Site, My Map or Apps Script project",
      reason:
        "Google's API cannot create Sites or My Maps; Apps Script projects are made by the Apps Script API on script.googleapis.com, a second address.",
      route: `${BROWSER} For Apps Script, the Apps Script API once connect lets a service reach a second address.`,
    }
  ),
  (parts) =>
    defineFunction({
      ...writes,
      ...parts,
      id: "google-drive::files::create-app",
      input: Schema.Struct({
        account,
        name: Schema.NonEmptyString,
        parent_id: Schema.optionalKey(Id),
        type: Schema.Literals(["site", "map", "script"]),
      }),
      output: File,
    })
);

export const requestAccess = planned(
  refusing(
    "Asks the owner of a file the account cannot open for access to it, with a role and a message.",
    {
      capability: "Requesting access to a file",
      reason:
        "Google's API lets an owner answer requests for access, not ask for it.",
      route: BROWSER,
    }
  ),
  (parts) =>
    defineFunction({
      ...writes,
      ...parts,
      id: "google-drive::access::request",
      input: Schema.Struct({
        account,
        file_id: FileId,
        message: Schema.optionalKey(Schema.String),
        role: Schema.optionalKey(
          Schema.Literals(["reader", "commenter", "writer"])
        ),
      }),
      output: Done,
    })
);

export const blockUser = planned(
  refusing(
    "Blocks a person: their files no longer reach the account and they cannot share with it.",
    {
      capability: "Blocking someone",
      reason: "Google's API has no blocking.",
      route: BROWSER,
    }
  ),
  (parts) =>
    defineFunction({
      ...writes,
      ...parts,
      id: "google-drive::users::block",
      input: Schema.Struct({ account, email: Email }),
      output: Done,
    })
);

export const listSpam = planned(
  refusing("Lists the files Drive moved to its spam view.", {
    capability: "Seeing Drive's spam",
    reason: "Google's API does not show Drive's spam view.",
    route: BROWSER,
  }),
  (parts) =>
    defineFunction({
      ...reads,
      ...parts,
      id: "google-drive::spam::list",
      input: Schema.Struct({ account, ...PageInput(100, "50") }),
      output: Schema.Struct({
        files: Schema.Array(File),
        next_page_token: NextPage,
      }),
    })
);

export const reportFile = planned(
  refusing(
    "Reports a file shared with the account as spam or abuse, as Drive's Report does.",
    {
      capability: "Reporting a file as spam or abuse",
      reason: "Google's API has no report.",
      route: BROWSER,
    }
  ),
  (parts) =>
    defineFunction({
      ...writes,
      ...parts,
      id: "google-drive::files::report",
      input: Schema.Struct({
        account,
        details: Schema.optionalKey(Schema.String),
        id: FileId,
        reason: Schema.Literals(["spam", "abuse"]),
      }),
      output: Done,
    })
);

const Settings = Schema.Struct({
  convert_uploads: Schema.Boolean.annotate({
    description: "Uploaded Office files become Google files.",
  }),
  density: Schema.Literals(["comfortable", "cozy", "compact"]),
  language: Schema.String,
  notifications: Schema.Struct({
    browser: Schema.Boolean,
    email: Schema.Boolean,
  }),
  offline: Schema.Boolean.annotate({
    description: "Recent files are kept on this computer.",
  }),
  suggestions: Schema.Boolean.annotate({
    description: "Suggested files on Drive's home.",
  }),
  theme: Schema.Literals(["light", "dark", "device"]),
});

export const getSettings = planned(
  refusing(
    "Reads the account's Drive settings: converting uploads, language, notifications, suggestions, offline use, density and theme.",
    {
      capability: "Seeing Drive's settings",
      reason: "Google's API does not show Drive's settings.",
      route: BROWSER,
    }
  ),
  (parts) =>
    defineFunction({
      ...reads,
      ...parts,
      id: "google-drive::settings::get",
      input: Schema.Struct({ account }),
      output: Settings,
    })
);

export const updateSettings = planned(
  refusing(
    "Changes the account's Drive settings; leaves out what is not given.",
    {
      capability: "Changing Drive's settings",
      reason: "Google's API cannot change Drive's settings.",
      route: BROWSER,
    }
  ),
  (parts) =>
    defineFunction({
      ...writes,
      ...parts,
      id: "google-drive::settings::update",
      input: Schema.Struct({
        account,
        convert_uploads: Schema.optionalKey(Schema.Boolean),
        density: Schema.optionalKey(
          Schema.Literals(["comfortable", "cozy", "compact"])
        ),
        language: Schema.optionalKey(Schema.String),
        notifications: Schema.optionalKey(
          Schema.Struct({
            browser: Schema.optionalKey(Schema.Boolean),
            email: Schema.optionalKey(Schema.Boolean),
          })
        ),
        offline: Schema.optionalKey(Schema.Boolean),
        suggestions: Schema.optionalKey(Schema.Boolean),
        theme: Schema.optionalKey(Schema.Literals(["light", "dark", "device"])),
      }),
      output: Settings,
    })
);

export const listComputers = planned(
  refusing(
    "Lists the computers Drive for desktop backs up into the account, with the folders each backs up.",
    {
      capability: "Seeing backed-up computers",
      reason: "Google's API does not show the Computers view.",
      route: BROWSER,
    }
  ),
  (parts) =>
    defineFunction({
      ...reads,
      ...parts,
      id: "google-drive::computers::list",
      input: Schema.Struct({ account }),
      output: Schema.Struct({
        computers: Schema.Array(
          Schema.Struct({
            folders: Schema.Array(File),
            name: Schema.String,
          })
        ),
      }),
    })
);

export const requestSignature = planned(
  refusing(
    "Asks people to sign a PDF or a Google Doc with Drive's eSignature, in the order given.",
    {
      capability: "Requesting an eSignature",
      reason: "Google's API has no eSignature.",
      route: BROWSER,
    }
  ),
  (parts) =>
    defineFunction({
      ...writes,
      ...parts,
      id: "google-drive::signatures::request",
      input: Schema.Struct({
        account,
        due_at: Schema.optionalKey(RFC3339),
        file_id: FileId,
        message: Schema.optionalKey(Schema.String),
        signers: Schema.Array(Email).check(Schema.isMinLength(1)),
      }),
      output: Schema.Struct({ request_id: Schema.String }),
    })
);

export const installApp = planned(
  refusing(
    "Connects an app from the Google Workspace Marketplace to the account's Drive.",
    {
      capability: "Connecting an app to Drive",
      reason: "Google's API lists connected apps but cannot connect one.",
      route: BROWSER,
    }
  ),
  (parts) =>
    defineFunction({
      ...writes,
      ...parts,
      id: "google-drive::apps::install",
      input: Schema.Struct({
        account,
        id: Schema.String.annotate({
          description: "The app's Marketplace id.",
        }),
      }),
      output: Done,
    })
);
