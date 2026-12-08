/* oxlint-disable max-classes-per-file -- the worker's own failures, a few lines each. */
// What every function shares: the account and calendar fields, paging, who Google emails, and the
// failures.
import { Schema } from "effect";

import { service } from "./service.ts";
import { CalendarId } from "./shapes.ts";

export { ServiceRefused, UnexpectedAnswer } from "signalbox-connect/service";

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

/** The event was cancelled: there is nothing left to answer. */
export class EventCancelled extends Schema.TaggedError<EventCancelled>()(
  "EventCancelled",
  { event_id: Schema.String }
) {
  override get message() {
    return `Event ${this.event_id} was cancelled by its organizer, so there is no invitation to answer.`;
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
export const { account } = service;

export const calendarId = Schema.optionalKey(
  CalendarId.annotate({
    description:
      "Which calendar, from google-calendar::calendars::list; primary, the account's own, unless given.",
  })
);

export const SendUpdates = Schema.optionalKey(
  Schema.Literals(["all", "externalOnly", "none"]).annotate({
    description:
      "Who Google emails about it: all guests, only those outside Google Calendar, or none. Google's own default unless given.",
  })
);

/**
 * What every refusing function shares: its failures, and a description that says it refuses. A
 * function whose route will check times or invitations declares those failures now, so its
 * contract does not change when the route is built.
 */
export const refusing = (description: string) => ({
  description: `${description} Not offered yet: fails with NeedsAnotherRoute, which names the planned route.`,
  error: Schema.Union([Failure, NeedsAnotherRoute]),
});
export const refusingTimes = (description: string) => ({
  ...refusing(description),
  error: Schema.Union([Failure, NeedsAnotherRoute, BadTimes]),
});
