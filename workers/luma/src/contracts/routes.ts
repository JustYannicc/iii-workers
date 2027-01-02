/* oxlint-disable no-redeclare, max-classes-per-file -- a schema and its type share a name; the failures live beside the contracts that raise them. */
// What a person does in Luma's own app that neither Luma's API nor its MCP server offers: the
// guest's own actions (registering, paying, cancelling, their ticket, following a calendar,
// invitations) and the host's check-in. They run on luma.com's own pages, signed in as the person,
// through the web-sessions worker: this worker describes the site and the steps, web-sessions
// drives the pages and never hands over the session.
//
// Every action that changes something is two calls. luma::prepare runs its steps up to the one that
// acts and returns a quote with what the page showed (the event, the ticket, its price, the host
// or calendar, checkout's total). The action takes that quote and those words as its whole input,
// so approval-gate shows the person exactly them, and acts only on that person's recorded allow of
// that very call, once (person-approval); then the page must show exactly the same words again
// right before the step that acts, or nothing is done (web-sessions).
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
  QuoteRefused,
} from "person-approval/contract";
import { approvalLine, asked, own, takesOnly } from "person-approval/line";
import { Failure as SiteFailure } from "web-sessions/contracts";

import {
  buyLine,
  cancelRegistrationLine,
  checkInLine,
  followLine,
  registerLine,
  unfollowLine,
} from "../site-lines.ts";
import { CalendarId, EventId, Failure, optional } from "./shapes.ts";

export { NeedsPersonApproval, QuoteRefused } from "person-approval/contract";
export {
  NeedsPerson,
  NotAsAgreed,
  PageChanged,
  TooFast,
} from "web-sessions/contracts";

/** A page did not hold what this worker reads off it: the steps need looking at. */
export class UnexpectedPage extends Schema.TaggedError<UnexpectedPage>()(
  "UnexpectedPage",
  { what: Schema.String }
) {
  override get message() {
    return `luma.com: ${this.what} was not where this worker reads it; its steps (src/pages.ts) need looking at.`;
  }
}

/**
 * An action was sent to luma.com but no answer came back in time: it may have happened. Look with
 * luma::tickets::mine (or the calendar's page) before preparing it again.
 */
export class OutcomeUnknown extends Schema.TaggedError<OutcomeUnknown>()(
  "OutcomeUnknown",
  { action: Schema.String, reason: Schema.String }
) {
  override get message() {
    return `It is not known whether ${this.action} happened (${this.reason}): look before preparing it again.`;
  }
}

/** Only the person does this, on Luma's own pages. */
export class NotPossible extends Schema.TaggedError<NotPossible>()(
  "NotPossible",
  { capability: Schema.String, reason: Schema.String }
) {
  override get message() {
    return `${this.capability} cannot be done for an agent: ${this.reason}`;
  }
}

/** What a page run can fail with: web-sessions' own failures, and a page not as expected. */
export const PageFailure = Schema.Union([SiteFailure, UnexpectedPage]);

/** The person's Luma sign-in on luma.com, which web-sessions keeps. */
export const web = optional(
  Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/u)),
  "Which Luma sign-in to act as, such as personal. Leave out for the default."
);

export const Action = Schema.Literals([
  "register",
  "buy",
  "cancel",
  "follow",
  "unfollow",
  "check-in",
]).annotate({
  description:
    "register: a free ticket, or asking to join; buy: a paid ticket; cancel: not going any more; follow and unfollow: a calendar; check-in: a guest at the person's own event.",
});
export type Action = typeof Action.Type;

const Answer = Schema.Struct({
  label: Schema.NonEmptyString.annotate({
    description: "The question as the registration form labels it.",
  }),
  value: Schema.String,
});

const PrepareInput = Schema.Struct({
  account: web,
  action: Action,
  answers: optional(
    Schema.Array(Answer).check(Schema.isMaxLength(20)),
    "Answers to the host's questions, by their label."
  ),
  calendar_id: optional(CalendarId, "For follow and unfollow."),
  event_id: optional(EventId, "For register, buy, cancel and check-in."),
  guest: optional(
    Schema.String.check(Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/u)),
    "For check-in: the guest's email, which the check-in page finds exactly."
  ),
  quantity: optional(
    Schema.Int.check(Schema.isBetween({ maximum: 10, minimum: 1 })),
    "How many tickets, for register and buy; 1 unless given."
  ),
  ticket: optional(
    Schema.NonEmptyString,
    "For register and buy: the ticket type's name, from luma::registration::form. register takes only a ticket whose price reads as free."
  ),
}).check(
  Schema.makeFilter((input) => {
    const wants = (
      name: string,
      value: string | undefined,
      actions: readonly Action[]
    ) => (actions.includes(input.action) && value === undefined ? [name] : []);
    const missing = [
      ...wants("event_id", input.event_id, [
        "register",
        "buy",
        "cancel",
        "check-in",
      ]),
      ...wants("ticket", input.ticket, ["register", "buy"]),
      ...wants("calendar_id", input.calendar_id, ["follow", "unfollow"]),
      ...wants("guest", input.guest, ["check-in"]),
    ];
    return (
      missing.length === 0 || `${input.action} needs ${missing.join(" and ")}`
    );
  })
);

/** What the page showed, by preview, field by field: null where it showed nothing there. */
export const Shown = Schema.Record(
  Schema.String,
  Schema.Record(Schema.String, Schema.NullOr(Schema.String))
);
export type Shown = typeof Shown.Type;

/** What the person approves: what the page showed, what the call asked, and what it costs. */
const Approved = {
  asked: Schema.Record(Schema.String, Schema.String).annotate({
    description:
      "What the call asked for that the page does not show (which event or calendar, how many, the answers, the guest), as luma::prepare gave it. Held by the quote; not read on the page.",
  }),
  quote: Schema.String.annotate({
    description: "From luma::prepare; good for one call.",
  }),
  shows: Shown.annotate({
    description:
      "What luma.com showed at prepare, by part of the page and field by field, as luma::prepare gave it: the event, the ticket and its price, the host or the calendar, and for buy checkout's total. The action goes ahead only if the page shows exactly these again right before it acts.",
  }),
  total: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
    description:
      "What checkout charges, in the currency's smallest unit; 0 unless buying.",
  }),
};

export const prepare = defineFunction({
  title: "Prepare something on Luma",
  description:
    "Gets an action on Luma's own pages ready and stops before it changes anything: returns a quote with what the page shows the person is to approve (the event, the ticket, the price; the calendar; the guest) and, for buy, the total. Pass the quote, the shows and the total, unchanged, to the action's own function. Changes nothing on Luma, but runs the action's own steps up to that point, so it is not read-only.",
  error: Schema.Union([PageFailure, Failure]),
  id: "luma::prepare",
  // It changes nothing on Luma; it keeps a quote in this worker's own state.
  onBehalf: "nobody_else",
  input: takesOnly(PrepareInput),
  output: Schema.Struct({
    action: Action,
    expires: Schema.String,
    ...Approved,
  }),
});

const Done = Schema.Struct({
  done: Schema.Boolean,
  page_says: Schema.NullOr(Schema.String).annotate({
    description:
      "What the page said afterwards, such as You're In or Pending Approval.",
  }),
});

/** What each action takes: the quote, and what the person reads of it. */
const ActionCall = Schema.Struct({ account: web, ...Approved });
/** The inputs of the actions, and the lines the person reads. */
export const registering = asked(ActionCall, registerLine);
export const buying = asked(ActionCall, buyLine);
export const cancelling = asked(ActionCall, cancelRegistrationLine);
export const following = asked(ActionCall, followLine);
export const unfollowing = asked(ActionCall, unfollowLine);
export const checkingIn = asked(ActionCall, checkInLine);

const acting = (
  id: string,
  title: string,
  description: string,
  onBehalf: "spends" | "sends",
  input: typeof registering.input
) => ({
  title,
  approvalDescribe: describeId({ id }),
  description: `${description} Takes the quote luma::prepare gave for it, so the person approves exactly what the page showed; acts only on the person's recorded allow of this very call (NeedsPersonApproval otherwise), and refuses with NotAsAgreed, before acting, when the page no longer shows the same. OutcomeUnknown when it acted and what happened could not be read back: look before preparing it again.`,
  error: Schema.Union([
    PageFailure,
    NeedsPersonApproval,
    QuoteRefused,
    OutcomeUnknown,
  ]),
  id,
  input,
  onBehalf,
  output: Done,
});

export const register = defineFunction(
  acting(
    "luma::registration::register",
    "Register for an event",
    "Registers the person for an event with a free ticket, or asks to join, answering the host's questions: the host sees it.",
    "sends",
    registering.input
  )
);

export const buy = defineFunction(
  acting(
    "luma::registration::buy",
    "Buy a ticket",
    "Buys a ticket in Luma's checkout and registers the person: spends their money with the card or Link saved on Luma. A payment that waits for the person (3-D Secure, an app) stops with NeedsPerson payment_confirmation.",
    "spends",
    buying.input
  )
);

export const cancelRegistration = defineFunction(
  acting(
    "luma::registration::cancel",
    "Cancel your registration",
    "Cancels the person's registration for an event (Not going). A paid one is not refunded by that: refunds are the host's to give.",
    "sends",
    cancelling.input
  )
);

export const follow = defineFunction(
  acting(
    "luma::calendars::follow",
    "Follow a calendar",
    "Subscribes the person to a Luma calendar, so Luma emails them its new events; it can tell the calendar's admins of the new follower. luma::watch::add tells of them through iii without subscribing.",
    "sends",
    following.input
  )
);

export const unfollow = defineFunction(
  acting(
    "luma::calendars::unfollow",
    "Unfollow a calendar",
    "Unsubscribes the person from a Luma calendar.",
    "sends",
    unfollowing.input
  )
);

export const checkIn = defineFunction(
  acting(
    "luma::guests::check-in",
    "Check a guest in",
    "Checks a guest in at the person's own event, on its check-in page.",
    "sends",
    checkingIn.input
  )
);

export const describeRegister = describeContract({
  ...register,
  input: registering.described,
});
export const describeBuy = describeContract({
  ...buy,
  input: buying.described,
});
export const describeCancel = describeContract({
  ...cancelRegistration,
  input: cancelling.described,
});
export const describeFollow = describeContract({
  ...follow,
  input: following.described,
});
export const describeUnfollow = describeContract({
  ...unfollow,
  input: unfollowing.described,
});
export const describeCheckIn = describeContract({
  ...checkIn,
  input: checkingIn.described,
});

const CHANGES = {
  delete: "Delete the Luma account",
  email: "Change the email of the Luma account",
  "sign-in": "Change how the Luma account signs in",
} as const;

/** The input of accountSettings, and the line the person reads. */
export const settingsChange = asked(
  Schema.Struct({
    account: web,
    what: Schema.Literals(["email", "sign-in", "delete"]),
  }),
  ({ account: named, what }) =>
    approvalLine(own(CHANGES[what]), { account: named })
);

export const accountSettings = defineFunction({
  title: "Change the Luma account (not offered)",
  approvalDescribe: describeId({ id: "luma::account::change" }),
  description:
    "Changes the Luma account itself: its email, how it signs in, or deleting it. An agent never does this, so it always fails with NotPossible.",
  error: Schema.Union([...Failure.members, NotPossible, NeedsPersonApproval]),
  id: "luma::account::change",
  onBehalf: "administers",
  refuses:
    "It changes or hands over the Luma account itself, which only the person does, in Luma's settings",
  input: settingsChange.input,
  output: Schema.Struct({ done: Schema.Boolean }),
});
export const describeAccountSettings = describeContract({
  ...accountSettings,
  input: settingsChange.described,
});
