// The account around the aliases: who it is and its plan, its mailboxes, its own domains, its
// settings and SimpleLogin's notifications.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";

import {
  account,
  AliasGenerator,
  Stats,
  UserInfo,
  Domain,
  Failure,
  Mailbox,
  NextPage,
  Notification,
  NumericId,
  optional,
  page,
  RandomDomain,
  Settings,
  Trash,
} from "../shapes.ts";

export const getAccount = defineFunction({
  description:
    "Who the SimpleLogin account is, its plan and limits (premium, trial, free-plan alias limit, whether it may make an alias or a reverse alias now) and its totals of aliases and mail forwarded, replied to and blocked.",
  error: Failure,
  id: "simplelogin::account::get",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    ...UserInfo.fields,
    can_create_alias: Schema.Boolean,
    stats: Stats,
  }),
  readOnly: true,
});

export const listMailboxes = defineFunction({
  description:
    "Lists the account's mailboxes, the real addresses aliases forward to, with which is the default and which are verified.",
  error: Failure,
  id: "simplelogin::mailboxes::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ mailboxes: Schema.Array(Mailbox) }),
  readOnly: true,
});

// Adding a mailbox, or giving one a new address, makes SimpleLogin mail that address a link,
// naming the account: the address may be someone else's, so it is a send, on the person's
// approval of exactly that call.
const CREATE_MAILBOX = "simplelogin::mailboxes::create";
const UPDATE_MAILBOX = "simplelogin::mailboxes::update";

export const createMailbox = defineFunction({
  approvalDescribe: describeId({ id: CREATE_MAILBOX }),
  description:
    "Adds a mailbox. SimpleLogin mails it a link to verify it; aliases can forward to it once that is clicked. Runs only on the person's approval of exactly this call.",
  error: Schema.Union([Failure, NeedsPersonApproval]),
  id: CREATE_MAILBOX,
  onBehalf: "sends",
  input: Schema.Struct({
    account,
    email: Schema.NonEmptyString.annotate({
      description: "The mailbox's address.",
    }),
  }),
  output: Mailbox,
});

export const updateMailbox = defineFunction({
  description:
    "Makes a mailbox the default, or changes its address (SimpleLogin mails the new one a link to confirm), or cancels a change not yet confirmed. Runs only on the person's approval of exactly this call.",
  approvalDescribe: describeId({ id: UPDATE_MAILBOX }),
  error: Schema.Union([Failure, NeedsPersonApproval]),
  id: UPDATE_MAILBOX,
  onBehalf: "sends",
  input: Schema.Struct({
    account,
    cancel_email_change: optional(
      Schema.Literal(true),
      "Cancel an address change not yet confirmed."
    ),
    default: optional(Schema.Literal(true), "Make it the default mailbox."),
    email: optional(Schema.NonEmptyString, "Its new address."),
    id: NumericId,
  }),
  output: Mailbox,
});

export const deleteMailbox = defineFunction({
  description:
    "Removes a mailbox that is not the default. Its aliases move to transfer_aliases_to, or are deleted with it when that is left out.",
  error: Failure,
  id: "simplelogin::mailboxes::delete",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account,
    id: NumericId,
    transfer_aliases_to: optional(
      NumericId,
      "The mailbox its aliases move to."
    ),
  }),
  output: Schema.Struct({ id: Schema.Int }),
});

export const listDomains = defineFunction({
  description:
    "Lists the account's own domains (custom domains): verified or not, catch-all, the mailboxes their aliases forward to.",
  error: Failure,
  id: "simplelogin::domains::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ domains: Schema.Array(Domain) }),
  readOnly: true,
});

export const updateDomain = defineFunction({
  description:
    "Changes one of the account's own domains: catch-all, random prefixes, the display name, or which mailboxes its aliases forward to. Only the fields given change.",
  error: Failure,
  id: "simplelogin::domains::update",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account,
    catch_all: optional(
      Schema.Boolean,
      "Make an alias on the fly for mail to any address at it."
    ),
    id: NumericId,
    mailbox_ids: optional(
      Schema.NonEmptyArray(NumericId),
      "The mailboxes its aliases forward to."
    ),
    name: optional(
      Schema.NullOr(Schema.String),
      "The display name for its aliases; null removes it."
    ),
    random_prefix_generation: optional(
      Schema.Boolean,
      "Offer it for random aliases."
    ),
  }),
  output: Domain,
});

export const domainTrash = defineFunction({
  description:
    "Lists the aliases deleted from one of the account's own domains; SimpleLogin refuses to make them again.",
  error: Failure,
  id: "simplelogin::domains::trash",
  input: Schema.Struct({ account, id: NumericId }),
  output: Trash,
  readOnly: true,
});

export const getSettings = defineFunction({
  description:
    "The account's settings (how random aliases are made and on which domain, how senders are shown, notifications) and the domains random aliases can use.",
  error: Failure,
  id: "simplelogin::settings::get",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    random_alias_domains: Schema.Array(RandomDomain),
    settings: Settings,
  }),
  readOnly: true,
});

export const updateSettings = defineFunction({
  description: "Changes the account's settings. Only the fields given change.",
  error: Failure,
  id: "simplelogin::settings::update",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account,
    alias_generator: optional(AliasGenerator, "How random aliases are made."),
    notification: optional(
      Schema.Boolean,
      "Whether SimpleLogin sends its newsletters."
    ),
    random_alias_default_domain: optional(
      Schema.NonEmptyString,
      "One of the domains simplelogin::settings::get lists."
    ),
    random_alias_suffix: optional(
      Schema.Literals(["word", "random_string"]),
      "What ends a random alias's prefix."
    ),
    sender_format: optional(
      Schema.Literals(["AT", "A", "NAME_ONLY", "AT_ONLY", "NO_NAME"]),
      "How a forwarded mail's sender is shown."
    ),
  }),
  output: Settings,
});

export const listNotifications = defineFunction({
  description:
    "Lists SimpleLogin's notifications to the account, newest first.",
  error: Failure,
  id: "simplelogin::notifications::list",
  input: Schema.Struct({ account, page }),
  output: Schema.Struct({
    next_page: NextPage,
    notifications: Schema.Array(Notification),
  }),
  readOnly: true,
});

export const readNotification = defineFunction({
  description: "Marks one notification read.",
  error: Failure,
  id: "simplelogin::notifications::read",
  onBehalf: "nobody_else",
  input: Schema.Struct({ account, id: NumericId }),
  output: Schema.Struct({ id: Schema.Int }),
});

/** What approval-gate shows the person deciding on a mailbox added or changed. */
export const describeCreateMailbox = describeContract(createMailbox);
export const describeUpdateMailbox = describeContract(updateMailbox);
