// What a person can do in Drive that only Drive's own page offers: each function refuses with
// NotOffered until iii's browser worker drives drive.google.com for it, and already takes the
// input and gives the output it will have then.
import { Schema } from "effect";
import { reads } from "google-suite";
import { change, refused } from "google-suite/asking";
import { defineFunction } from "iii-effect/contract";
import {
  address,
  addressList,
  approvalLine,
  cut,
  exact,
  line,
  nothing,
  own,
  moment,
} from "person-approval/line";

import { Moment } from "./asks.ts";
import { account, Email, FileId, NextPage, PageInput } from "./common.ts";
import { File } from "./files.ts";
import { BROWSER, Done, planned } from "./planned.ts";

export const { contract: requestAccess, describe: describeRequestAccess } =
  refused({
    title: "Ask for access (not offered)",
    ...planned(
      "google-drive::access::request",
      "Asks the owner of a file the account cannot open for access to it, with a role and a message.",
      {
        capability: "Requesting access to a file",
        reason:
          "Google's API lets an owner answer requests for access, not ask for it.",
        route: BROWSER,
      }
    ),
    line: (input) =>
      approvalLine(
        line`Ask the owner of the Drive file with the id ${exact(input.file_id)} to let this account ${input.role === undefined ? line`open it` : line`be its ${own(input.role)}`}${input.message === undefined ? nothing : line`, saying ${cut(input.message)}`}`,
        { account: input.account }
      ),
    onBehalf: "sends",
    refuses:
      "Google's API lets an owner answer requests for access, not ask for it.",
    input: Schema.Struct({
      account,
      file_id: FileId,
      message: Schema.optionalKey(Schema.String),
      role: Schema.optionalKey(
        Schema.Literals(["reader", "commenter", "writer"])
      ),
    }),
    output: Done,
  });

export const { contract: blockUser, describe: describeBlockUser } = refused({
  title: "Block a person (not offered)",
  ...planned(
    "google-drive::users::block",
    "Blocks a person: their files no longer reach the account and they cannot share with it.",
    {
      capability: "Blocking someone",
      reason: "Google's API has no blocking.",
      route: BROWSER,
    }
  ),
  line: (input) =>
    approvalLine(
      line`Block ${address(input.email)} in Google Drive: they and this account no longer share files`,
      { account: input.account }
    ),
  onBehalf: "sends",
  refuses: "Google's API has no blocking.",
  input: Schema.Struct({ account, email: Email }),
  output: Done,
});

export const listSpam = defineFunction({
  title: "List files marked as spam",
  ...reads,
  ...planned(
    "google-drive::spam::list",
    "Lists the files Drive moved to its spam view.",
    {
      capability: "Seeing Drive's spam",
      reason: "Google's API does not show Drive's spam view.",
      route: BROWSER,
    }
  ),
  input: Schema.Struct({ account, ...PageInput(100, "50") }),
  output: Schema.Struct({
    files: Schema.Array(File),
    next_page_token: NextPage,
  }),
});

export const { contract: reportFile, describe: describeReportFile } = refused({
  title: "Report a file (not offered)",
  ...planned(
    "google-drive::files::report",
    "Reports a file shared with the account as spam or abuse, as Drive's Report does.",
    {
      capability: "Reporting a file as spam or abuse",
      reason: "Google's API has no report.",
      route: BROWSER,
    }
  ),
  line: (input) =>
    approvalLine(
      line`Report the Drive file with the id ${exact(input.id)} to Google as ${own(input.reason)}${input.details === undefined ? nothing : line`, saying ${cut(input.details)}`}`,
      { account: input.account }
    ),
  onBehalf: "sends",
  refuses: "Google's API has no report.",
  input: Schema.Struct({
    account,
    details: Schema.optionalKey(Schema.String),
    id: FileId,
    reason: Schema.Literals(["spam", "abuse"]),
  }),
  output: Done,
});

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

export const getSettings = defineFunction({
  title: "Show Drive settings",
  ...reads,
  ...planned(
    "google-drive::settings::get",
    "Reads the account's Drive settings: converting uploads, language, notifications, suggestions, offline use, density and theme.",
    {
      capability: "Seeing Drive's settings",
      reason: "Google's API does not show Drive's settings.",
      route: BROWSER,
    }
  ),
  input: Schema.Struct({ account }),
  output: Settings,
});

export const updateSettings = change({
  title: "Change Drive settings (not offered)",
  ...planned(
    "google-drive::settings::update",
    "Changes the account's Drive settings; leaves out what is not given.",
    {
      capability: "Changing Drive's settings",
      reason: "Google's API cannot change Drive's settings.",
      route: BROWSER,
    }
  ),
  refuses: "Google's API cannot change Drive's settings.",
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
});

export const listComputers = defineFunction({
  title: "List computers backed up to Drive",
  ...reads,
  ...planned(
    "google-drive::computers::list",
    "Lists the computers Drive for desktop backs up into the account, with the folders each backs up.",
    {
      capability: "Seeing backed-up computers",
      reason: "Google's API does not show the Computers view.",
      route: BROWSER,
    }
  ),
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    computers: Schema.Array(
      Schema.Struct({
        folders: Schema.Array(File),
        name: Schema.String,
      })
    ),
  }),
});

export const {
  contract: requestSignature,
  describe: describeRequestSignature,
} = refused({
  title: "Ask for a signature (not offered)",
  ...planned(
    "google-drive::signatures::request",
    "Asks people to sign a PDF or a Google Doc with Drive's eSignature, in the order given.",
    {
      capability: "Requesting an eSignature",
      reason: "Google's API has no eSignature.",
      route: BROWSER,
    }
  ),
  line: (input) =>
    approvalLine(
      line`Ask ${addressList(input.signers)} to sign the Drive file with the id ${exact(input.file_id)}${input.due_at === undefined ? nothing : line` by ${moment(input.due_at)}`}${input.message === undefined ? nothing : line`, saying ${cut(input.message)}`}`,
      { account: input.account }
    ),
  onBehalf: "sends",
  refuses: "Google's API has no eSignature.",
  input: Schema.Struct({
    account,
    due_at: Schema.optionalKey(Moment),
    file_id: FileId,
    message: Schema.optionalKey(Schema.String),
    signers: Schema.Array(Email).check(Schema.isMinLength(1)),
  }),
  output: Schema.Struct({ request_id: Schema.String }),
});

export const { contract: installApp, describe: describeInstallApp } = refused({
  title: "Install an app (not offered)",
  ...planned(
    "google-drive::apps::install",
    "Connects an app from the Google Workspace Marketplace to the account's Drive.",
    {
      capability: "Connecting an app to Drive",
      reason: "Google's API lists connected apps but cannot connect one.",
      route: BROWSER,
    }
  ),
  line: (input) =>
    approvalLine(
      line`Connect the Marketplace app with the id ${exact(input.id)} to Google Drive: its maker may then reach the files`,
      { account: input.account }
    ),
  onBehalf: "sends",
  refuses: "Google's API lists connected apps but cannot connect one.",
  input: Schema.Struct({
    account,
    id: Schema.String.annotate({
      description: "The app's Marketplace id.",
    }),
  }),
  output: Done,
});
