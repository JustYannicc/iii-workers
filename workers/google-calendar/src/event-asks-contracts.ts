// What is done to an event that others are on or come to see, on the person's approval of exactly
// that call (`onBehalf: "sends"`). Each carries what the person knows the event by, which the
// worker holds against Google before it changes anything.
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";
import { asked, askedWithTotals } from "person-approval/line";

import {
  ASKS,
  changesSomething,
  Count,
  describedBy,
  eventLinksNow,
  EventSendFailure,
  guestRightsNow,
  nameNow,
  namesItsZone,
  onCalendar,
  onEvent,
  onWholeEvent,
  publicCalendar,
  publicDestination,
  saysGuestRights,
  saysLinks,
  SendFailure,
} from "./asks.ts";
import { BadTimes, NotInvited, SendUpdates } from "./common.ts";
import { createLine, updateLine } from "./event-change-lines.ts";
import { changeable, MEET, newEvent } from "./event-contracts.ts";
import { invited } from "./event-extras.ts";
import {
  deleteLine,
  duplicateLine,
  moveLine,
  quickAddLine,
  respondLine,
} from "./event-lines.ts";
import {
  CalendarId,
  Email,
  Event,
  EventTime,
  Response,
  TimeZone,
} from "./shapes.ts";

/** What to do about a call that has no room even with its guests counted. */
const TOO_MUCH =
  "give it fewer other things at once, and the rest in another call";
/** Whether no address is named twice, however it is written: it would be counted and sent twice. */
const isEachOnce = (...lists: readonly (readonly string[] | undefined)[]) => {
  const all = lists.flatMap((emails = []) =>
    emails.map((email) => email.toLowerCase())
  );
  return new Set(all).size === all.length;
};
const CREATE = { id: "google-calendar::events::create-any" };
const CreateInput = Schema.Struct({
  ...onCalendar,
  ...newEvent,
  ...invited,
  public_calendar: publicCalendar,
  send_updates: SendUpdates,
});
const create = askedWithTotals(CreateInput, createLine, undefined, TOO_MUCH);
export const createAnyEvent = defineFunction({
  title: "Create an event with guests",
  ...writes,
  ...CREATE,
  approvalDescribe: describeId(CREATE),
  description: `Creates an event where google-calendar::events::create refuses: with guests, whom Google invites; with its details for everyone who sees the calendar; in somebody else's primary calendar; or in one everyone on the internet can see. ${ASKS} However many guests, the person is shown the whole call before they allow it. Many other things at once may leave no room in the line they read first: the call is refused then, and the rest goes in another.`,
  error: Schema.Union([SendFailure, BadTimes]),
  input: create.input.check(
    namesItsZone,
    Schema.makeFilter(
      ({ attendees, optional_attendees }) =>
        isEachOnce(attendees, optional_attendees) ||
        "name each guest once: required or optional"
    )
  ),
  onBehalf: "sends",
  output: Event,
});

const guests = (description: string) =>
  Schema.optionalKey(
    Schema.Array(Email).check(Schema.isMinLength(1)).annotate({ description })
  );

const INVITES_OR_RIGHTS =
  "the call invites guests or gives any of guests_can_invite_others, guests_can_modify and guests_can_see_other_guests";
const HAS_GUESTS = "guests_now is not 0";
const INVITES = "the call invites guests (add_guests, add_optional_guests)";
const COPIES_GUESTS = "it has guests (guests_now is not 0)";

const UPDATE = { id: "google-calendar::events::update-any" };
const UpdateInput = Schema.Struct({
  ...onWholeEvent,
  ...changeable,
  ...guestRightsNow(INVITES_OR_RIGHTS),
  ...eventLinksNow(INVITES),
  add_guests: guests("Guests to invite, by address; none who is on it."),
  add_optional_guests: guests(
    "Guests to invite whose coming is optional; none who is on it."
  ),
  make_optional: guests("Guests on it whose coming becomes optional."),
  make_required: guests("Guests on it whose coming is no longer optional."),
  may_decline: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "true exactly when the event declines invitations (its auto_decline is all or new) and this changes its times or how it repeats: Google may then decline others. The person reads it when approving, and nothing changes when it is otherwise.",
    })
  ),
  meet: Schema.optionalKey(
    Schema.Literal(true).annotate({ description: MEET })
  ),
  public_calendar: publicCalendar,
  remove_guests: guests("Guests to take off it, by address."),
  send_updates: SendUpdates,
  whole_series: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "true exactly when visibility is given and the id is one date of a repeating event (its recurring_event_id is not null): Google then changes every date of it, and ignores the change when it would show more. The person reads it when approving, and nothing changes when it is otherwise.",
    })
  ),
});
const update = askedWithTotals(UpdateInput, updateLine, undefined, TOO_MUCH);
export const updateAnyEvent = defineFunction({
  title: "Change an event with guests",
  ...writes,
  ...UPDATE,
  approvalDescribe: describeId(UPDATE),
  description: `Changes an event where google-calendar::events::update refuses, guests included: they see the change. Only the fields given change, and guests not named stay, with their answers. On a repeating event it changes every occurrence; on an occurrence's id, that one. ${ASKS} However many guests it names, the person is shown the whole call before they allow it. Many other changes at once may leave no room in the line they read first: the call is refused then, and the rest goes in another.`,
  error: EventSendFailure,
  input: update.input.check(
    namesItsZone,
    changesSomething(
      "add_guests",
      "add_optional_guests",
      "attachments",
      "busy",
      "color_id",
      "description",
      "end",
      "end_time_zone",
      "guests_can_invite_others",
      "guests_can_modify",
      "guests_can_see_other_guests",
      "label_id",
      "location",
      "make_optional",
      "make_required",
      "meet",
      "recurrence",
      "reminders",
      "remove_guests",
      "start",
      "summary",
      "time_zone",
      "visibility"
    ),
    Schema.makeFilter(
      (input) =>
        isEachOnce(
          input.add_guests,
          input.add_optional_guests,
          input.make_optional,
          input.make_required,
          input.remove_guests
        ) ||
        "name each guest once: added, taken off, made optional or made required"
    ),
    saysLinks(
      INVITES,
      (input) =>
        input.add_guests !== undefined ||
        input.add_optional_guests !== undefined
    ),
    saysGuestRights(INVITES_OR_RIGHTS, (input) =>
      [
        input.add_guests,
        input.add_optional_guests,
        input.guests_can_invite_others,
        input.guests_can_modify,
        input.guests_can_see_other_guests,
      ].some((each) => each !== undefined)
    )
  ),
  onBehalf: "sends",
  output: Schema.Struct({
    ...Event.fields,
    lost: Schema.optionalKey(
      Schema.NullOr(
        Schema.Array(
          Schema.Struct({
            email: Schema.String,
            response_now: Schema.NullOr(Response).annotate({
              description:
                "Their answer now; null when they are off the event.",
            }),
            response_was: Schema.NullOr(Response),
          })
        )
      ).annotate({
        description:
          "Given when the call changes guests: those it was to keep whom Google's answer no longer has, or has without the answer they had given, as new times do to it. Tell the person, who can invite them again. [] for none; null when Google does not say who is on the event. A guest added, or an answer given, in the instant between the last look and the change is not seen here.",
      })
    ),
  }),
});

const DELETE = { id: "google-calendar::events::delete-any" };
const DeleteInput = Schema.Struct({
  ...onWholeEvent,
  send_updates: SendUpdates,
  status_now: Schema.NullOr(
    Schema.Literals(["outOfOffice", "workingLocation"])
  ).annotate({
    description:
      "What it tells others about the person: its event_type when that is outOfOffice or workingLocation, else null. The person reads it when approving, and nothing changes when it is otherwise.",
  }),
});
const remove = asked(DeleteInput, deleteLine);
export const deleteAnyEvent = defineFunction({
  title: "Delete an event with guests",
  ...writes,
  ...DELETE,
  approvalDescribe: describeId(DELETE),
  description: `Deletes an event where google-calendar::events::delete refuses: with guests, who see it cancelled; an invitation, whose organizer is told the account declines; a repeating one with dates changed one by one; an out of office or a working location, which others see; one Google made from a mail or a contact; or one in somebody else's primary calendar. Google Calendar's bin keeps an event of the calendar's own for 30 days, and guests of one it brings back have to answer again; an invitation may not be in it. ${ASKS}`,
  error: EventSendFailure,
  input: remove.input,
  onBehalf: "sends",
  output: Schema.Struct({ deleted: Schema.String }),
});

const MOVE = { id: "google-calendar::events::move-any" };
const MoveInput = Schema.Struct({
  ...onWholeEvent,
  destination: CalendarId.annotate({
    description: "The calendar it moves to.",
  }),
  destination_name: nameNow,
  has_label_now: Schema.Boolean.annotate({
    description:
      "Whether it has one of its calendar's labels, which it may lose: its label_id is not null. The person reads it when approving, and nothing changes when it is otherwise.",
  }),
  public_destination: publicDestination,
  send_updates: SendUpdates,
});
const move = asked(MoveInput, moveLine);
export const moveAnyEvent = defineFunction({
  title: "Move an event with guests",
  ...writes,
  ...MOVE,
  approvalDescribe: describeId(MOVE),
  description: `Moves an event to another calendar of the account where google-calendar::events::move refuses: with guests, a repeating one with dates changed one by one, or from or to a calendar somebody else has access to. Whoever sees only the first calendar loses sight of it. The second becomes its organizer, whose Google Meet rules then hold for its link. Google moves no event with more than 200 guests. A label belongs to its calendar, and Google does not say whether the event keeps it. ${ASKS}`,
  error: EventSendFailure,
  input: move.input,
  onBehalf: "sends",
  output: Event,
});

const DUPLICATE = { id: "google-calendar::events::duplicate-any" };
const DuplicateInput = Schema.Struct({
  ...onEvent,
  ...guestRightsNow(HAS_GUESTS),
  ...eventLinksNow(COPIES_GUESTS),
  destination: Schema.optionalKey(
    CalendarId.annotate({
      description: "The calendar the copy goes in; the same unless given.",
    })
  ),
  destination_name: Schema.optionalKey(nameNow),
  end: Schema.optionalKey(EventTime),
  guests_now: Count.annotate({
    description:
      "How many are on the event beside the calendar's own person, whom Google invites to the copy: its attendees whose self is false. An event whose attendees_omitted is true cannot be copied. The person reads it when approving, and nothing changes when it is otherwise.",
  }),
  public_destination: publicDestination,
  public_details: Schema.Boolean.annotate({
    description:
      "Whether its details are for everyone who sees the calendar, and the copy's then too: its visibility is public. The person reads it when approving, and nothing changes when it is otherwise.",
  }),
  send_updates: SendUpdates,
  start: Schema.optionalKey(
    EventTime.annotate({
      description:
        "The copy's start; give end with it. The original's unless given.",
    })
  ),
  time_zone: Schema.optionalKey(TimeZone),
});
const duplicate = asked(DuplicateInput, duplicateLine);
export const duplicateAnyEvent = defineFunction({
  title: "Copy an event with its guests",
  ...writes,
  ...DUPLICATE,
  approvalDescribe: describeId(DUPLICATE),
  description: `Copies an event where google-calendar::events::duplicate refuses: with its guests, whom Google invites to the copy; one whose details everyone who sees the calendar reads; or into somebody else's primary calendar, one everyone on the internet can see, or another somebody else has access to. Dates of a repeating event changed one by one are copied as they were. ${ASKS}`,
  error: EventSendFailure,
  input: duplicate.input.check(
    Schema.makeFilter(({ repeats_now, start, time_zone }) =>
      repeats_now && start?.includes("T") === true && time_zone === undefined
        ? "give time_zone with the new times of an event that repeats"
        : true
    ),
    namesItsZone,
    Schema.makeFilter(({ destination, destination_name }) =>
      (destination === undefined) === (destination_name === undefined)
        ? true
        : "give destination and destination_name together, or neither"
    ),
    saysGuestRights(HAS_GUESTS, ({ guests_now }) => guests_now !== 0),
    saysLinks(COPIES_GUESTS, ({ guests_now }) => guests_now !== 0)
  ),
  onBehalf: "sends",
  output: Event,
});

const RESPOND = { id: "google-calendar::events::respond" };
const RespondInput = Schema.Struct({
  ...onEvent,
  comment: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "A note with the answer, which every guest can read, not only the organizer.",
    })
  ),
  response: Schema.Literals(["accepted", "declined", "tentative"]),
  send_updates: SendUpdates,
});
const answer = asked(RespondInput, respondLine);
export const respond = defineFunction({
  title: "Answer an invitation",
  ...writes,
  ...RESPOND,
  approvalDescribe: describeId(RESPOND),
  description: `Answers an invitation in a Google Calendar as the guest whose calendar it is (the account's own unless calendar_id names another): accepted, declined or tentative, with an optional note every guest can read. The organizer is told. The other guests and their answers stay as they are. An occurrence's id answers that occurrence; its recurring_event_id answers the whole series. ${ASKS}`,
  error: Schema.Union([EventSendFailure, NotInvited]),
  input: answer.input,
  onBehalf: "sends",
  output: Event,
});

const QUICK_ADD = { id: "google-calendar::events::quick-add" };
const QuickAddInput = Schema.Struct({
  ...onCalendar,
  public_calendar: publicCalendar,
  send_updates: SendUpdates,
  text: Schema.String.check(Schema.isMinLength(1)),
});
const quick = asked(QuickAddInput, quickAddLine);
export const quickAdd = defineFunction({
  title: "Create an event from a sentence",
  ...writes,
  ...QUICK_ADD,
  approvalDescribe: describeId(QUICK_ADD),
  description: `Creates an event from a sentence, as Google Calendar's quick add reads it, such as "Lunch with Ada tomorrow 12:30". Google may read guests in it and invite them, which nobody can tell beforehand. ${ASKS} google-calendar::events::create makes an event without guests without asking.`,
  error: SendFailure,
  input: quick.input,
  onBehalf: "sends",
  output: Event,
});

/** What the person approving each reads; approval-gate calls them. They change nothing. */
export const describeCreateAny = Object.assign(
  describeContract({ ...createAnyEvent, input: create.described }),
  { line: create.line }
);
export const describeUpdateAny = Object.assign(
  describeContract({ ...updateAnyEvent, input: update.described }),
  { line: update.line }
);
export const describeDeleteAny = describedBy(deleteAnyEvent, remove);
export const describeMoveAny = describedBy(moveAnyEvent, move);
export const describeDuplicateAny = describedBy(duplicateAnyEvent, duplicate);
export const describeRespond = describedBy(respond, answer);
export const describeQuickAdd = describedBy(quickAdd, quick);
