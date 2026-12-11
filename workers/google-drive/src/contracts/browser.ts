// What a person can do in Drive that only Drive's own page offers: each function refuses with
// NotOffered until iii's browser worker drives drive.google.com for it, and already takes the
// input and gives the output it will have then.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  Email,
  FileId,
  NextPage,
  PageInput,
  RFC3339,
} from "./common.ts";
import { File } from "./files.ts";
import { BROWSER, Done, planned } from "./planned.ts";

export const requestAccess = planned(
  "Asks the owner of a file the account cannot open for access to it, with a role and a message.",
  {
    capability: "Requesting access to a file",
    reason:
      "Google's API lets an owner answer requests for access, not ask for it.",
    route: BROWSER,
  },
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
  "Blocks a person: their files no longer reach the account and they cannot share with it.",
  {
    capability: "Blocking someone",
    reason: "Google's API has no blocking.",
    route: BROWSER,
  },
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
  "Lists the files Drive moved to its spam view.",
  {
    capability: "Seeing Drive's spam",
    reason: "Google's API does not show Drive's spam view.",
    route: BROWSER,
  },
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
  "Reports a file shared with the account as spam or abuse, as Drive's Report does.",
  {
    capability: "Reporting a file as spam or abuse",
    reason: "Google's API has no report.",
    route: BROWSER,
  },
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
  "Reads the account's Drive settings: converting uploads, language, notifications, suggestions, offline use, density and theme.",
  {
    capability: "Seeing Drive's settings",
    reason: "Google's API does not show Drive's settings.",
    route: BROWSER,
  },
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
  "Changes the account's Drive settings; leaves out what is not given.",
  {
    capability: "Changing Drive's settings",
    reason: "Google's API cannot change Drive's settings.",
    route: BROWSER,
  },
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
  "Lists the computers Drive for desktop backs up into the account, with the folders each backs up.",
  {
    capability: "Seeing backed-up computers",
    reason: "Google's API does not show the Computers view.",
    route: BROWSER,
  },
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
  "Asks people to sign a PDF or a Google Doc with Drive's eSignature, in the order given.",
  {
    capability: "Requesting an eSignature",
    reason: "Google's API has no eSignature.",
    route: BROWSER,
  },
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
  "Connects an app from the Google Workspace Marketplace to the account's Drive.",
  {
    capability: "Connecting an app to Drive",
    reason: "Google's API lists connected apps but cannot connect one.",
    route: BROWSER,
  },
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
