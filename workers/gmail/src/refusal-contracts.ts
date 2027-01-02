import { Id } from "connect/service";
// What a person can do in Gmail and this worker cannot, mostly because Google's API does not offer it
// to their own sign-in. Each has
// its function already, under the name and with the input and output it will keep, so a caller's
// code does not change the day its route is built: today it fails with NotOffered, naming the
// route planned for it. When a route lands only the handler changes.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction, SecretRef } from "iii-effect";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";

import { InlineCompose, MessageSent } from "./compose-contracts.ts";
import { NotOffered } from "./not-offered.ts";
import { SendAs } from "./send-as-contracts.ts";
import { service } from "./service.ts";
import { AutoForwarding, ForwardingAddress } from "./setting-shapes.ts";
import { AddressInPath } from "./thin.ts";

const { account, Failure } = service;
const opt = Schema.optionalKey;

/** What every refusing function shares: its failures, and a description that says it refuses. */
const refusing = (description: string) => ({
  description: `${description} Not offered yet: fails with NotOffered, which names the planned route.`,
  error: Schema.Union([Failure, NotOffered]),
});

/** One that will ask the person first, once it is offered. */
const refusingAsking = (description: string) => ({
  ...refusing(description),
  error: Schema.Union([Failure, NotOffered, NeedsPersonApproval]),
});

export const NO_API = "Google's Gmail API does not offer it.";
/** https://support.google.com/mail/answer/17101213 */
export const ENDED =
  "Gmail has taken no new mailbox to fetch from since 2026, and stops fetching in January 2027.";
export const ADMIN_ONLY =
  "Google's API allows it only to a Workspace administrator's service account with domain-wide authority, never to a person's own sign-in.";
export const NOT_BUILT =
  "Gmail's API offers it and a new sign-in allows it, but this worker does not do it yet; Gmail deletes the trash and spam for good after 30 days by itself.";

const Done = Schema.Struct({ done: Schema.Literal(true) });
const Ids = (most: number, what: string) =>
  Schema.Array(Id)
    .check(Schema.isMinLength(1), Schema.isMaxLength(most))
    .annotate({ description: `The ${what}, up to ${most}.` });

// Mail

export const muteThread = defineFunction({
  title: "Mute conversations (not offered)",
  ...writes,
  ...refusing(
    "Mutes conversations: they leave the inbox, and later replies skip it too."
  ),
  id: "gmail::threads::mute",
  input: Schema.Struct({
    account,
    ids: Ids(100, "conversations (thread ids)"),
    muted: opt(Schema.Boolean.annotate({ description: "false unmutes." })),
  }),
  output: Schema.Struct({ ids: Schema.Array(Schema.String) }),
  onBehalf: "nobody_else",
  refuses: NO_API,
});

export const reportPhishing = defineFunction({
  title: "Report phishing (not offered)",
  ...writes,
  ...refusingAsking(
    "Reports a message as phishing to Google, which gets a copy of it, files too."
  ),
  approvalDescribe: describeId({ id: "gmail::messages::report-phishing" }),
  id: "gmail::messages::report-phishing",
  input: Schema.Struct({ account, message_id: Id }),
  output: Done,
  onBehalf: "sends",
  refuses: NO_API,
});
export const describeReportPhishing = describeContract(reportPhishing);

const Template = Schema.Struct({
  body: Schema.String,
  id: Schema.String,
  name: Schema.String,
  subject: Schema.String,
});

export const listTemplates = defineFunction({
  title: "List templates (not offered)",
  ...reads,
  ...refusing(
    "Lists the account's saved templates (Templates in Gmail's compose window)."
  ),
  id: "gmail::templates::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ templates: Schema.Array(Template) }),
});

export const saveTemplate = defineFunction({
  title: "Save a template (not offered)",
  ...writes,
  ...refusingAsking(
    "Saves a draft as a template, or over an existing one, which is then gone."
  ),
  approvalDescribe: describeId({ id: "gmail::templates::save" }),
  id: "gmail::templates::save",
  input: Schema.Struct({
    account,
    draft_id: Id,
    replace_id: opt(
      Schema.String.annotate({ description: "Overwrite this template." })
    ),
  }),
  output: Template,
  onBehalf: "deletes_for_good",
  refuses: NO_API,
});
export const describeSaveTemplate = describeContract(saveTemplate);

export const sendConfidential = defineFunction({
  title: "Send confidential mail (not offered)",
  ...writes,
  ...refusingAsking(
    "Sends an email in confidential mode: it expires, cannot be forwarded, copied, printed or downloaded, and may need a passcode."
  ),
  approvalDescribe: describeId({ id: "gmail::messages::send-confidential" }),
  id: "gmail::messages::send-confidential",
  input: Schema.Struct({
    ...InlineCompose.fields,
    expires_in_days: Schema.Literals([1, 7, 30, 90, 1825]).annotate({
      description:
        "1 day, a week, a month, 3 months or 5 years, as Gmail offers.",
    }),
    passcode: opt(
      Schema.Literals(["none", "sms"]).annotate({
        description: "sms: recipients get a passcode by text message.",
      })
    ),
  }),
  output: MessageSent,
  onBehalf: "sends",
  refuses: NO_API,
});
export const describeSendConfidential = describeContract(sendConfidential);

// Settings

export const Display = Schema.Struct({
  auto_advance: opt(Schema.Literals(["newer", "older", "list"])),
  conversation_view: opt(Schema.Boolean),
  density: opt(Schema.Literals(["default", "comfortable", "compact"])),
  desktop_notifications: opt(Schema.Literals(["off", "all", "important"])),
  inbox_type: opt(
    Schema.Literals([
      "default",
      "important_first",
      "unread_first",
      "starred_first",
      "priority",
      "multiple",
    ])
  ),
  keyboard_shortcuts: opt(Schema.Boolean),
  nudges: opt(Schema.Boolean),
  reading_pane: opt(Schema.Literals(["none", "right", "below"])),
  smart_compose: opt(Schema.Boolean),
  smart_reply: opt(Schema.Boolean),
  tabs: opt(
    Schema.Array(
      Schema.Literals(["social", "promotions", "updates", "forums"])
    ).annotate({
      description: "The inbox tabs shown beside Primary.",
    })
  ),
  theme: opt(Schema.String),
  undo_send_seconds: opt(Schema.Literals([5, 10, 20, 30])),
});

export const getDisplay = defineFunction({
  title: "Show display settings (not offered)",
  ...reads,
  ...refusing(
    "Reads Gmail's display and behaviour settings: inbox type and tabs, reading pane, density, conversation view, undo-send period, smart compose and reply, nudges, shortcuts, notifications, auto-advance, theme."
  ),
  id: "gmail::settings::display::get",
  input: Schema.Struct({ account }),
  output: Display,
});

export const updateDisplay = defineFunction({
  title: "Change display settings (not offered)",
  ...writes,
  ...refusing(
    "Changes Gmail's display and behaviour settings; only the fields given change."
  ),
  id: "gmail::settings::display::update",
  input: Schema.Struct({ ...Display.fields, account }),
  output: Display,
  onBehalf: "nobody_else",
  refuses: NO_API,
});

export const checkMailFrom = defineFunction({
  title: "Fetch mail from elsewhere (not offered)",
  ...writes,
  ...refusingAsking(
    "Adds another mailbox whose mail Gmail fetches by POP (Check mail from other accounts), which Gmail has ended for new mailboxes: have the other provider forward its mail instead."
  ),
  approvalDescribe: describeId({
    id: "gmail::settings::accounts::check-mail-from",
  }),
  id: "gmail::settings::accounts::check-mail-from",
  input: Schema.Struct({
    account,
    address: AddressInPath,
    label: opt(
      Schema.String.annotate({ description: "Label fetched mail with this." })
    ),
    leave_copy: opt(
      Schema.Boolean.annotate({
        description: "Leave a copy on the other server.",
      })
    ),
    password: SecretRef.annotate({
      description:
        "The other mailbox's password, as secret://NAME in iii's secrets worker.",
    }),
    port: Schema.Int.check(Schema.isBetween({ maximum: 65_535, minimum: 1 })),
    server: Schema.String.annotate({
      description: "The POP server, such as pop.example.com.",
    }),
    ssl: opt(Schema.Boolean),
    username: Schema.String,
  }),
  output: Done,
  onBehalf: "sends",
  refuses: ENDED,
});
export const describeCheckMailFrom = describeContract(checkMailFrom);

export const getStorage = defineFunction({
  title: "Show storage used (not offered)",
  ...reads,
  ...refusing(
    "Reads how much of the account's storage is used, Gmail's share of it, and the limit."
  ),
  id: "gmail::profile::storage",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    gmail_bytes: Schema.NullOr(Schema.Int),
    limit_bytes: Schema.NullOr(
      Schema.Int.annotate({ description: "null when unlimited." })
    ),
    used_bytes: Schema.Int,
  }),
});

// Open only to an administrator's service account

export const updateAutoForwarding = defineFunction({
  title: "Change forwarding (not offered)",
  ...writes,
  ...refusingAsking(
    "Turns forwarding of all new mail but spam on or off, to a verified forwarding address. Filters that forward are apart from it."
  ),
  approvalDescribe: describeId({
    id: "gmail::settings::auto-forwarding::update",
  }),
  id: "gmail::settings::auto-forwarding::update",
  input: Schema.Struct({ ...AutoForwarding.fields, account }),
  output: AutoForwarding,
  onBehalf: "sends",
  refuses: ADMIN_ONLY,
});
export const describeUpdateAutoForwarding =
  describeContract(updateAutoForwarding);

export const createForwardingAddress = defineFunction({
  title: "Add a forwarding address (not offered)",
  ...writes,
  ...refusingAsking(
    "Adds a forwarding address; Gmail sends it a confirmation email before it can be used, unless it is in the same organization."
  ),
  approvalDescribe: describeId({
    id: "gmail::settings::forwarding-addresses::create",
  }),
  id: "gmail::settings::forwarding-addresses::create",
  input: Schema.Struct({ account, forwardingEmail: AddressInPath }),
  output: ForwardingAddress,
  onBehalf: "sends",
  refuses: ADMIN_ONLY,
});
export const describeCreateForwardingAddress = describeContract(
  createForwardingAddress
);

export const deleteForwardingAddress = defineFunction({
  title: "Drop a forwarding address (not offered)",
  ...writes,
  ...refusingAsking("Removes a forwarding address."),
  approvalDescribe: describeId({
    id: "gmail::settings::forwarding-addresses::delete",
  }),
  id: "gmail::settings::forwarding-addresses::delete",
  input: Schema.Struct({ account, forwardingEmail: AddressInPath }),
  output: Schema.Struct({ forwardingEmail: Schema.String }),
  onBehalf: "sends",
  refuses: ADMIN_ONLY,
});
export const describeDeleteForwardingAddress = describeContract(
  deleteForwardingAddress
);

export const createSendAs = defineFunction({
  title: "Add a sender address (not offered)",
  ...writes,
  ...refusingAsking(
    "Adds a send-as address; one outside the account's domain is verified by email first."
  ),
  approvalDescribe: describeId({ id: "gmail::send-as::create" }),
  id: "gmail::send-as::create",
  input: Schema.Struct({
    account,
    displayName: opt(Schema.String),
    replyToAddress: opt(Schema.String),
    sendAsEmail: AddressInPath,
    signature: opt(Schema.String),
    treatAsAlias: opt(Schema.Boolean),
  }),
  output: SendAs,
  onBehalf: "sends",
  refuses: ADMIN_ONLY,
});
export const describeCreateSendAs = describeContract(createSendAs);

export const deleteSendAs = defineFunction({
  title: "Remove a sender address (not offered)",
  ...writes,
  ...refusingAsking("Removes a send-as address."),
  approvalDescribe: describeId({ id: "gmail::send-as::delete" }),
  id: "gmail::send-as::delete",
  input: Schema.Struct({ account, sendAsEmail: AddressInPath }),
  output: Schema.Struct({ sendAsEmail: Schema.String }),
  onBehalf: "deletes_for_good",
  refuses: ADMIN_ONLY,
});
export const describeDeleteSendAs = describeContract(deleteSendAs);

export const verifySendAs = defineFunction({
  title: "Verify a sender address (not offered)",
  ...writes,
  ...refusingAsking(
    "Sends a send-as address its verification email again, while it is not confirmed."
  ),
  approvalDescribe: describeId({ id: "gmail::send-as::verify" }),
  id: "gmail::send-as::verify",
  input: Schema.Struct({ account, sendAsEmail: AddressInPath }),
  output: Schema.Struct({ sendAsEmail: Schema.String }),
  onBehalf: "sends",
  refuses: ADMIN_ONLY,
});
export const describeVerifySendAs = describeContract(verifySendAs);

const Delegate = Schema.Struct({
  delegateEmail: Schema.String,
  verificationStatus: opt(Schema.String),
});

export const listDelegates = defineFunction({
  title: "List who reads your mail (not offered)",
  ...reads,
  ...refusing(
    "Lists who may read, send and delete mail as the account (delegates)."
  ),
  id: "gmail::settings::delegates::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ delegates: Schema.Array(Delegate) }),
});

export const createDelegate = defineFunction({
  title: "Let someone read your mail (not offered)",
  ...writes,
  ...refusingAsking(
    "Grants someone access to the account's mail as a delegate: with a Workspace account only somebody of the same organization. Whoever gets a mail they send may see their address."
  ),
  approvalDescribe: describeId({ id: "gmail::settings::delegates::create" }),
  id: "gmail::settings::delegates::create",
  input: Schema.Struct({ account, delegateEmail: AddressInPath }),
  output: Delegate,
  onBehalf: "sends",
  refuses: ADMIN_ONLY,
});
export const describeCreateDelegate = describeContract(createDelegate);

export const deleteDelegate = defineFunction({
  title: "Stop sharing your mail (not offered)",
  ...writes,
  ...refusingAsking("Removes a delegate."),
  approvalDescribe: describeId({ id: "gmail::settings::delegates::delete" }),
  id: "gmail::settings::delegates::delete",
  input: Schema.Struct({ account, delegateEmail: AddressInPath }),
  output: Schema.Struct({ delegateEmail: Schema.String }),
  onBehalf: "sends",
  refuses: ADMIN_ONLY,
});
export const describeDeleteDelegate = describeContract(deleteDelegate);

// Not built yet

export const deleteForever = defineFunction({
  title: "Delete mail for good (not offered)",
  ...writes,
  ...refusingAsking("Deletes messages for good, skipping the trash."),
  approvalDescribe: describeId({ id: "gmail::messages::delete-forever" }),
  id: "gmail::messages::delete-forever",
  input: Schema.Struct({ account, ids: Ids(1000, "messages") }),
  output: Schema.Struct({ ids: Schema.Array(Schema.String) }),
  onBehalf: "deletes_for_good",
  refuses: NOT_BUILT,
});
export const describeDeleteForever = describeContract(deleteForever);

export const emptyTrash = defineFunction({
  title: "Empty the trash (not offered)",
  ...writes,
  ...refusingAsking("Deletes everything in the trash for good."),
  approvalDescribe: describeId({ id: "gmail::trash::empty" }),
  id: "gmail::trash::empty",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ deleted: Schema.Int }),
  onBehalf: "deletes_for_good",
  refuses: NOT_BUILT,
});
export const describeEmptyTrash = describeContract(emptyTrash);

export const emptySpam = defineFunction({
  title: "Empty spam (not offered)",
  ...writes,
  ...refusingAsking("Deletes everything in Spam for good."),
  approvalDescribe: describeId({ id: "gmail::spam::empty" }),
  id: "gmail::spam::empty",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ deleted: Schema.Int }),
  onBehalf: "deletes_for_good",
  refuses: NOT_BUILT,
});
export const describeEmptySpam = describeContract(emptySpam);
