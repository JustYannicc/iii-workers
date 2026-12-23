// What a change of an event replaces, in the form a change takes, so that whoever asked can put it
// back.
import { given } from "connect/service";
import { Schema } from "effect";

import { Reminder } from "./calendar-shapes.ts";
import type { updateEvent } from "./event-contracts.ts";
import type { GoogleEvent } from "./google.ts";
import { when } from "./when.ts";

type Input = typeof updateEvent.input.Type;

const isReminder = Schema.is(Reminder);

/** Null for the calendar's own reminders. */
const remindersNow = ({ reminders }: GoogleEvent) =>
  reminders === undefined || reminders.useDefault === true
    ? null
    : (reminders.overrides ?? []).filter(isReminder);

/** Who sees its details now; Google's confidential is private under an older name. */
export const visibilityNow = ({ visibility = "default" }: GoogleEvent) =>
  visibility === "default" || visibility === "public" ? visibility : "private";

/** A label takes the place of a colour, so whichever it had is what puts its look back. */
const lookNow = ({ colorId, eventLabelId }: GoogleEvent, input: Input) => {
  if (input.color_id === undefined && input.label_id === undefined) {
    return {};
  }
  if (eventLabelId !== undefined && eventLabelId !== "") {
    return { label_id: eventLabelId };
  }
  return colorId === undefined && input.label_id !== undefined
    ? { label_id: "" }
    : { color_id: colorId ?? "" };
};

const timesNow = ({ end, start }: GoogleEvent, input: Input) =>
  input.start === undefined &&
  input.end === undefined &&
  input.time_zone === undefined
    ? {}
    : given({
        end: end?.date ?? end?.dateTime,
        start: start?.date ?? start?.dateTime,
        time_zone: start?.timeZone,
      });

const attachmentsNow = ({ attachments = [] }: GoogleEvent) =>
  attachments.map(({ fileUrl, title }) => given({ file_url: fileUrl, title }));

/** What the change replaces of the event; nothing for a field it does not give. */
export const replaced = (event: GoogleEvent, input: Input) => ({
  ...given({
    attachments: when(input.attachments !== undefined, attachmentsNow(event)),
    busy: when(input.busy !== undefined, event.transparency !== "transparent"),
    description: when(input.description !== undefined, event.description ?? ""),
    guests_can_invite_others: when(
      input.guests_can_invite_others !== undefined,
      event.guestsCanInviteOthers ?? true
    ),
    guests_can_modify: when(
      input.guests_can_modify !== undefined,
      event.guestsCanModify ?? false
    ),
    guests_can_see_other_guests: when(
      input.guests_can_see_other_guests !== undefined,
      event.guestsCanSeeOtherGuests ?? true
    ),
    location: when(input.location !== undefined, event.location ?? ""),
    recurrence: when(input.recurrence !== undefined, event.recurrence ?? []),
    reminders: when(input.reminders !== undefined, remindersNow(event)),
    summary: when(input.summary !== undefined, event.summary ?? ""),
    visibility: when(input.visibility !== undefined, visibilityNow(event)),
  }),
  ...lookNow(event, input),
  ...timesNow(event, input),
});
