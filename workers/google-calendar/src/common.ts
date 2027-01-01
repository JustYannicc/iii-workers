/* oxlint-disable max-classes-per-file -- the worker's own failures, a few lines each. */
// What every function shares: the account and calendar fields, paging, who Google emails, and the
// failures.
import { toolFailures } from "connect/tool-contract";
import { Schema } from "effect";
import { NeedsPersonApproval } from "person-approval/contract";

import { service } from "./service.ts";
import { CalendarId } from "./shapes.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";

/** Times that cannot make an event or a range: an end before the start, a date with a time. */
export class BadTimes extends Schema.TaggedError<BadTimes>()("BadTimes", {
  reason: Schema.String,
}) {
  override get message() {
    return `The times do not fit together: ${this.reason}`;
  }
}

/** The account is not on the event's guest list, so it has no invitation to answer. */
export class NotInvited extends Schema.TaggedError<NotInvited>()("NotInvited", {
  event_id: Schema.String,
}) {
  override get message() {
    return `The account is not a guest of event ${this.event_id}, so there is no invitation to answer.`;
  }
}

/** The event was deleted or cancelled: there is nothing left to answer, change or delete. */
export class EventCancelled extends Schema.TaggedError<EventCancelled>()(
  "EventCancelled",
  { event_id: Schema.String }
) {
  override get message() {
    return `Event ${this.event_id} was deleted, or cancelled by its organizer: nothing was changed.`;
  }
}

/** The event has another version than the call names, or than it had at the first look. */
export class ChangedMeanwhile extends Schema.TaggedError<ChangedMeanwhile>()(
  "ChangedMeanwhile",
  {
    event_id: Schema.String,
    // A caller gets a failure's fields and not its message, so what to do is a field.
    how: Schema.tag("Nothing was done. Read the event again, then ask again."),
  }
) {
  override get message() {
    return `Event ${this.event_id} was changed meanwhile. ${this.how}`;
  }
}

/** A version as this worker gives it; a call with anything else is refused, and nothing changes. */
export const Version = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/u));

/** The version of an event a change that runs is meant for, when the caller read it. */
export const version = Schema.optionalKey(
  Version.annotate({
    description:
      "The version of the event that was read, as google-calendar::events::get gives it: with it nothing is done once somebody changed the event since, a guest's answer aside. Without it only a change after this call's own look is seen.",
  })
);

/** Google did not say its own version of the event, so a change in the last instant could not show. */
export class CannotTellVersion extends Schema.TaggedError<CannotTellVersion>()(
  "CannotTellVersion",
  {
    event_id: Schema.String,
    how: Schema.tag(
      "Nothing was done. The person does it in Google Calendar, or try again later."
    ),
  }
) {
  override get message() {
    return `Google did not say which version of event ${this.event_id} it has. ${this.how}`;
  }
}

/** What a change of an event fails with when it is gone, or not the one the call is about. */
export const NotThatEvent = Schema.Union([
  CannotTellVersion,
  ChangedMeanwhile,
  EventCancelled,
]);

/** The calendar has an event with this UID already, which importing it again would replace. */
export class AlreadyThere extends Schema.TaggedError<AlreadyThere>()(
  "AlreadyThere",
  { deleted: Schema.Boolean, event_id: Schema.String }
) {
  override get message() {
    return this.deleted
      ? `Nothing was imported: a deleted event with this UID, ${this.event_id}, may still be in the calendar's bin, and importing would replace it. The person restores it there, or google-calendar::events::create makes a new one.`
      : `Nothing was imported: event ${this.event_id} of this calendar has this UID already. google-calendar::events::update changes it.`;
  }
}

/** The call names a field the function does not take. Nothing was changed. */
export class FieldNotTaken extends Schema.TaggedError<FieldNotTaken>()(
  "FieldNotTaken",
  { fields: Schema.Array(Schema.String), function_id: Schema.String }
) {
  override get message() {
    return `Nothing was changed: ${this.function_id} does not take ${this.fields.join(", ")}. Leave it out, or use the function that takes it.`;
  }
}

const instead = Schema.String.annotate({
  description: "The function that makes an event of its own instead.",
});

/** Google did not say whether the calendar has this UID, which importing would then replace. */
export class CannotTellUid extends Schema.TaggedError<CannotTellUid>()(
  "CannotTellUid",
  { function_id: instead }
) {
  override get message() {
    return `Nothing was imported: Google did not say whether the calendar has an event with this UID already, and importing would replace it. ${this.function_id} makes a new one.`;
  }
}

/** The calendar is somebody else's primary one, where this function writes nothing. */
export class SomebodyElsesPrimary extends Schema.TaggedError<SomebodyElsesPrimary>()(
  "SomebodyElsesPrimary",
  { function_id: instead }
) {
  override get message() {
    return `Nothing was made: the calendar is somebody else's primary one, or nobody can tell whose it is, and this function does not write there. ${this.function_id} makes an event there, once the person approved exactly that call.`;
  }
}

/**
 * "The data owner of a calendar cannot remove this calendar from their calendar list"
 * (https://developers.google.com/workspace/calendar/api/concepts/events-calendars). Nothing was taken
 * off.
 */
export class OnOwnersList extends Schema.TaggedError<OnOwnersList>()(
  "OnOwnersList",
  {
    function_id: Schema.String.annotate({
      description: "The function that hides it from the list instead.",
    }),
  }
) {
  override get message() {
    return `Nothing was changed: the calendar is the account's own, or Google does not say whose it is, and Google takes none off its owner's list. ${this.function_id} with hidden puts it out of sight, which can be undone.`;
  }
}

/**
 * Something a person can do in Google Calendar that Google's API does not offer, and how the
 * worker means to reach it. The function exists so the gap is seen, never silent.
 */
export class NeedsAnotherRoute extends Schema.TaggedError<NeedsAnotherRoute>()(
  "NeedsAnotherRoute",
  { capability: Schema.String, reason: Schema.String, route: Schema.String }
) {
  override get message() {
    return `${this.capability}: ${this.reason} Planned route: ${this.route}`;
  }
}

/** What any Calendar function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
export const ToolReadFailure = Schema.Union([Failure, ...toolFailures]);
export const { account } = service;

/** The same for a write, which refuses a field it does not take. */
export const WriteFailure = Schema.Union([Failure, FieldNotTaken]);

export const calendarId = Schema.optionalKey(
  CalendarId.annotate({
    description:
      "Which calendar, from google-calendar::calendars::list; primary, the account's own, unless given.",
  })
);

/** Whom Google emails when a call does not say, said outright so that the line read stays true. */
export const SENT_TO = "externalOnly";

export const SendUpdates = Schema.optionalKey(
  Schema.Literals(["all", "externalOnly", "none"]).annotate({
    description:
      "Whom Google emails about it: all guests, only those outside Google Calendar (externalOnly, also when not given), or none. It only decides the emails: guests who use Google Calendar see the event there in any case, and with none some may never get it.",
  })
);

/**
 * What every function that is not offered yet shares: its failures, and a description that says it
 * refuses. A function whose route will check times or invitations declares those failures now, so
 * its contract does not change when the route is built.
 */
export const notOffered = (description: string) => ({
  description: `${description} Not offered yet: fails with NeedsAnotherRoute, which names the planned route.`,
  error: Schema.Union([Failure, NeedsAnotherRoute]),
});
/** One that will ask the person first, once it is offered. */
export const notOfferedSend = (description: string) => ({
  ...notOffered(description),
  error: Schema.Union([
    Failure,
    NeedsAnotherRoute,
    NeedsPersonApproval,
    BadTimes,
  ]),
});
export const notOfferedTimes = (description: string) => ({
  ...notOffered(description),
  error: Schema.Union([Failure, NeedsAnotherRoute, BadTimes]),
});
