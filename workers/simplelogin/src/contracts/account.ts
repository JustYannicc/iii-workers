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
  address,
  approvalLine,
  asked,
  exact,
  joined,
  line,
  own,
  shorter,
  takesOnly,
} from "person-approval/line";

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
import { ApprovedFailure } from "./deletions.ts";

export const getAccount = defineFunction({
  title: "Show your account",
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
  title: "List mailboxes",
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

const TOO_LONG =
  "the address is too long for one line: let them do it on SimpleLogin's site";

/** The input of a new mailbox, held to the line the person reads. */
export const newMailbox = asked(
  Schema.Struct({
    account,
    email: Schema.NonEmptyString.annotate({
      description: "The mailbox's address.",
    }),
  }),
  ({ account: named, email }) =>
    approvalLine(
      line`Add ${address(email)} as a SimpleLogin mailbox. SimpleLogin mails that address a link to verify`,
      { account: named }
    ),
  undefined,
  TOO_LONG
);

/** The input of a mailbox's change, held to the line the person reads. */
export const mailboxChange = asked(
  Schema.Struct({
    account,
    cancel_email_change: optional(
      Schema.Literal(true),
      "Cancel an address change not yet confirmed. Not together with email."
    ),
    default: optional(Schema.Literal(true), "Make it the default mailbox."),
    email: optional(Schema.NonEmptyString, "Its new address."),
    email_now: Schema.NonEmptyString.annotate({
      description:
        "Its address as it is now, as simplelogin::mailboxes::list gives it. The person approving reads it, and nothing is changed when the id is another's.",
    }),
    id: NumericId,
  }),
  ({
    account: named,
    cancel_email_change,
    default: isDefault,
    email,
    email_now,
    id,
  }) =>
    approvalLine(
      line`${shorter(own("Change the SimpleLogin mailbox"), own("SimpleLogin mailbox"))} ${address(email_now)}: ${joined(
        [
          ...(email === undefined
            ? []
            : [
                line`its address becomes ${address(email)}, ${shorter(own("once the link SimpleLogin mails there is clicked"), own("once the link mailed there is clicked"))}`,
              ]),
          ...(isDefault === true
            ? [shorter(own("it becomes the default"), own("made the default"))]
            : []),
          ...(cancel_email_change === true
            ? [
                shorter(
                  own("its pending address change is cancelled"),
                  own("pending address change cancelled")
                ),
              ]
            : []),
        ]
      )}`,
      { account: named, id }
    ),
  ({ cancel_email_change, default: isDefault, email }) => {
    // SimpleLogin sets the new address first and then cancels it: the link it mailed would do nothing.
    if (email !== undefined && cancel_email_change !== undefined) {
      return "send either email or cancel_email_change: together, SimpleLogin cancels the new address at once";
    }
    return [cancel_email_change, isDefault, email].every(
      (one) => one === undefined
    )
      ? "it names no change: give default, email or cancel_email_change"
      : undefined;
  },
  TOO_LONG
);

export const createMailbox = defineFunction({
  title: "Add a mailbox",
  approvalDescribe: describeId({ id: CREATE_MAILBOX }),
  description:
    "Adds a mailbox. SimpleLogin mails it a link to verify it; aliases can forward to it once that is clicked. Runs only on the person's approval of exactly this call.",
  error: Schema.Union([Failure, NeedsPersonApproval]),
  id: CREATE_MAILBOX,
  onBehalf: "sends",
  input: newMailbox.input,
  output: Mailbox,
});

export const updateMailbox = defineFunction({
  title: "Change a mailbox",
  description:
    "Makes a mailbox the default, or changes its address (SimpleLogin mails the new one a link to confirm), or cancels a change not yet confirmed. Runs only on the person's approval of exactly this call, which names the mailbox by its address now.",
  approvalDescribe: describeId({ id: UPDATE_MAILBOX }),
  error: ApprovedFailure,
  id: UPDATE_MAILBOX,
  onBehalf: "sends",
  input: mailboxChange.input,
  output: Mailbox,
});

/** What the person approving either reads; approval-gate calls them. They change nothing. */
export const describeCreateMailbox = describeContract({
  ...createMailbox,
  input: newMailbox.described,
});
export const describeUpdateMailbox = describeContract({
  ...updateMailbox,
  input: mailboxChange.described,
});

const DELETE_MAILBOX = "simplelogin::mailboxes::delete";

const OtherMailbox = Schema.Struct({
  email_now: Schema.NonEmptyString.annotate({
    description: "Its address, as simplelogin::mailboxes::list gives it.",
  }),
  id: NumericId,
});

const DeleteMailboxInput = Schema.Struct({
  account,
  aliases_now: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
    description:
      "How many aliases forward to it, nb_alias of simplelogin::mailboxes::list. The person approving reads it, and nothing is deleted when it is another number.",
  }),
  email_now: Schema.NonEmptyString.annotate({
    description:
      "Its address, as simplelogin::mailboxes::list gives it. The person approving reads it, and nothing is deleted when the id is another's.",
  }),
  id: NumericId,
  transfer_aliases_to: optional(
    OtherMailbox,
    "The mailbox its aliases move to; when it is left out, those without another mailbox go with it."
  ),
});

/**
 * What becomes of the aliases that forward to a mailbox once it is gone. SimpleLogin keeps one that
 * has another mailbox too, and moves the rest to its trash, or deletes them at once when the person
 * set it so there (its API does not say which). Those on a domain of the person's own always go at
 * once.
 */
const aliasesThen = (many: number, to: string | undefined) => {
  if (many === 0) {
    return line`No alias forwards to it`;
  }
  if (to !== undefined) {
    return many === 1
      ? line`Its one alias forwards to ${exact(to)} instead`
      : line`Its ${many} aliases forward to ${exact(to)} instead`;
  }
  return many === 1
    ? line`Its one alias goes too unless it has another mailbox, maybe at once, on your own domain always`
    : line`Of its ${many} aliases, those without another mailbox go too, maybe at once, on your own domain always`;
};

const deleteMailboxLine = ({
  account: named,
  aliases_now,
  email_now,
  id,
  transfer_aliases_to: to,
}: typeof DeleteMailboxInput.Type) =>
  approvalLine(
    line`Delete the SimpleLogin mailbox ${exact(email_now)} for good. ${aliasesThen(aliases_now, to?.email_now)}`,
    { account: named, id }
  );

/** The input of the change, held to the line the person reads. */
export const mailboxDeletion = asked(DeleteMailboxInput, deleteMailboxLine);

export const deleteMailbox = defineFunction({
  title: "Remove a mailbox",
  approvalDescribe: describeId({ id: DELETE_MAILBOX }),
  description:
    "Removes a mailbox that is not the default, for good, on the person's approval of exactly this call, which names it. Its aliases move to transfer_aliases_to. When that is left out, those that forward to another mailbox too stay, and the rest go to SimpleLogin's trash for 30 days, or are deleted at once: when the person set it so there, and always when they are on a domain or subdomain of their own.",
  error: ApprovedFailure,
  id: DELETE_MAILBOX,
  onBehalf: "deletes_for_good",
  input: mailboxDeletion.input,
  output: Schema.Struct({ id: Schema.Int }),
});

/** What the person approving it reads; approval-gate calls it. It changes nothing. */
export const describeDeleteMailbox = describeContract({
  ...deleteMailbox,
  input: mailboxDeletion.described,
});

export const listDomains = defineFunction({
  title: "List your domains",
  description:
    "Lists the account's own domains (custom domains): verified or not, catch-all, the mailboxes their aliases forward to.",
  error: Failure,
  id: "simplelogin::domains::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ domains: Schema.Array(Domain) }),
  readOnly: true,
});

export const updateDomain = defineFunction({
  title: "Change a domain",
  description:
    "Changes one of the account's own domains: catch-all, random prefixes, the display name, or which mailboxes its aliases forward to. Only the fields given change.",
  error: Failure,
  id: "simplelogin::domains::update",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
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
    })
  ),
  output: Domain,
});

export const domainTrash = defineFunction({
  title: "List a domain's deleted aliases",
  description:
    "Lists the aliases deleted from one of the account's own domains; SimpleLogin refuses to make them again until the person takes them off this list on its website.",
  error: Failure,
  id: "simplelogin::domains::trash",
  input: Schema.Struct({ account, id: NumericId }),
  output: Trash,
  readOnly: true,
});

export const getSettings = defineFunction({
  title: "Show your settings",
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
  title: "Change your settings",
  description: "Changes the account's settings. Only the fields given change.",
  error: Failure,
  id: "simplelogin::settings::update",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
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
    })
  ),
  output: Settings,
});

export const listNotifications = defineFunction({
  title: "List notifications",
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
  title: "Mark a notification as read",
  description: "Marks one notification read.",
  error: Failure,
  id: "simplelogin::notifications::read",
  onBehalf: "nobody_else",
  input: takesOnly(Schema.Struct({ account, id: NumericId })),
  output: Schema.Struct({ id: Schema.Int }),
});
