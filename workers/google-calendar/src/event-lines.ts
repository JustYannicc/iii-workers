// The lines about an event as a whole, as the person approving reads them: which one, when, in
// which calendar, what happens to it and whom that reaches. Guests who stay as they are come by
// their number; event-change-lines.ts names those a call adds or takes off.
import {
  approvalLine,
  count,
  exact,
  line,
  mayGo,
  nothing,
  own,
  shorter,
} from "person-approval/line";

import { sized, spreads } from "./event-parts.ts";
import type { RightsNow } from "./event-parts.ts";
import { moment, timesSaid } from "./span.ts";
import { calendarCalled, isMade, isSameName } from "./whose.ts";

export type SendUpdates = "all" | "externalOnly" | "none" | undefined;

/** What is said when there is room, and when there is not. */
const MAILS = {
  all: ["Google mails the guests", "Mails the guests"],
  externalOnly: [
    "Google mails guests not on Google Calendar",
    "Mails non-Google guests",
  ],
  // Google warns that without mails an event may not reach calendars elsewhere, or be lost for some
  // (https://developers.google.com/workspace/calendar/api/v3/reference/events/insert#sendUpdates).
  none: [
    "No mails, so some guests may never learn of it",
    "No mails, some may miss it",
  ],
} as const;

const MAILED = {
  all: ["Google mails all guests", "Mails all guests"],
  externalOnly: [
    "Google mails only guests not on Google Calendar",
    "Mails non-Google guests",
  ],
  none: ["Google mails nobody", "Mails nobody"],
} as const;

const mailsIn = (
  words: typeof MAILED | typeof MAILS,
  send_updates: SendUpdates = "externalOnly"
) => {
  const [full, short] = words[send_updates];
  return line`. ${shorter(own(full), own(short))}`;
};

/** Whom Google mails where nobody can say who the guests are, or they see the change anyway. */
const mailed = (send_updates: SendUpdates) => mailsIn(MAILED, send_updates);

/** Whom Google mails: always said when anybody else is on the event, or when the call says it. */
export const mails = (send_updates: SendUpdates, hasGuests: boolean) => {
  if (hasGuests) {
    return mailsIn(MAILS, send_updates);
  }
  return send_updates === undefined ? nothing : mailed(send_updates);
};

export const seenByAll = (isPublic: boolean) =>
  isPublic ? own(". Calendar is PUBLIC") : nothing;

export interface EventNow {
  readonly account?: string | undefined;
  readonly calendar_id?: string | undefined;
  readonly calendar_name: string;
  readonly guests_now: number | null;
  readonly organizer_now: string | null;
  readonly repeats_now: boolean;
  readonly start_now: string;
  readonly summary_now: string | null;
}

export const titled = (title: string | null) =>
  title === null || title === "" ? own("without a title") : sized(title);

/** Whose event it is, when it is someone else's. A calendar's own address says nothing to a person. */
const organizedBy = (organizer: string | null) => {
  if (organizer === null) {
    return nothing;
  }
  return isMade(organizer)
    ? own(" of another calendar")
    : line` by ${exact(organizer)}`;
};

const guestsIn = (guests: number | null) => {
  if (guests === 0) {
    return nothing;
  }
  if (guests === null) {
    return own(", with guests Google does not count");
  }
  const many = count(guests, "guest");
  return shorter(line`, with its ${many}`, line`, ${many}`);
};

/** Which event a call acts on. */
export const eventOf = (now: EventNow, withId = true) => {
  const title = line`${mayGo(2, titled(now.summary_now), own("an event"))}${organizedBy(now.organizer_now)}`;
  const start = moment(now.start_now);
  const which = now.repeats_now
    ? line`ALL dates of ${title}, first ${start}`
    : line`${shorter(own("the event "), nothing)}${title}, ${start}`;
  return line`${which}, calendar ${calendarCalled(now.calendar_name, now.calendar_id, withId)}${guestsIn(now.guests_now)}`;
};

/** What others no longer see once such an event is gone. */
const STATUS = {
  outOfOffice: ", which tells others that the person is away",
  workingLocation: ", which tells others where the person works",
} as const;

const BIN = shorter(
  own("The bin keeps it 30 days, maybe not all of it"),
  own("Bin 30 days, maybe not all")
);
/**
 * What the bin has of an event of the calendar's own. Guests of one it gives back have to answer
 * again (https://support.google.com/calendar/answer/37113).
 */
const keptInBin = (hasGuests: boolean) =>
  hasGuests
    ? line`${BIN}${shorter(own(", and guests then answer again"), own(", guests then answer again"), nothing)}`
    : BIN;

/**
 * An event made on a calendar the person may not change does not show in their bin
 * (https://support.google.com/calendar/answer/37113).
 */
const NOT_IN_BIN = shorter(
  own("The bin may not have it afterwards"),
  own("Maybe not in the bin")
);

export const deleteLine = (
  input: EventNow & {
    readonly send_updates?: SendUpdates;
    readonly status_now: keyof typeof STATUS | null;
  }
) => {
  const isTheirs = input.organizer_now === null;
  const hasGuests = input.guests_now !== 0;
  const guests = hasGuests ? own(": it goes for them too") : nothing;
  const declines = shorter(
    own(": its organizer is told NO"),
    own(": organizer told NO")
  );
  const status =
    input.status_now === null ? nothing : own(STATUS[input.status_now]);
  return approvalLine(
    line`Delete ${eventOf(input)}${status}${isTheirs ? guests : declines}. ${isTheirs ? keptInBin(hasGuests) : NOT_IN_BIN}${mails(input.send_updates, !isTheirs || hasGuests)}`,
    { account: input.account }
  );
};

interface Destination {
  readonly destination?: string | undefined;
  readonly destination_name?: string | undefined;
  readonly public_destination: boolean;
  readonly send_updates?: SendUpdates;
}

/** What becomes of dates changed one by one when a whole series changes is not known. */
export const losesDates = (repeats: boolean) =>
  repeats
    ? line`. ${shorter(own("What was changed on single dates"), own("Changed dates"))} may be LOST`
    : nothing;

/** The same with the label a moved event has, both in one where room is short. */
const losesByMoving = (repeats: boolean, hasLabel: boolean) => {
  if (!hasLabel) {
    return losesDates(repeats);
  }
  const label = shorter(
    own(". Its label may be LOST"),
    own(". Label may be LOST")
  );
  return repeats
    ? shorter(
        line`${losesDates(repeats)}${label}`,
        own(". Changed dates, label may be LOST")
      )
    : label;
};

/**
 * A move also changes who organizes the event
 * (https://developers.google.com/workspace/calendar/api/v3/reference/events/move).
 */
export const moveLine = (
  input: Destination &
    EventNow & {
      readonly destination_name: string;
      readonly has_label_now: boolean;
    }
) => {
  const { calendar_name, destination, destination_name } = input;
  // Two names tell the two calendars apart where room is short; one name for both does not.
  const isOneName = isSameName(calendar_name, destination_name);
  const from = shorter(eventOf(input), eventOf(input, isOneName));
  const to = shorter(
    line`the calendar ${calendarCalled(destination_name, destination)}`,
    line`calendar ${calendarCalled(destination_name, destination, isOneName)}`
  );
  const seen = shorter(
    own(
      "Those who see only the first LOSE sight of it, those of the second then see it"
    ),
    own("Old viewers LOSE it, new see it")
  );
  const isPublic = input.public_destination
    ? shorter(seenByAll(true), own(". It is PUBLIC"))
    : nothing;
  return approvalLine(
    line`Move ${from}, to ${to}, ${shorter(own("which then organizes it"), own("new organizer"))}. ${seen}${losesByMoving(input.repeats_now, input.has_label_now)}${mails(input.send_updates, input.guests_now !== 0 || input.organizer_now !== null)}${isPublic}`,
    { account: input.account }
  );
};

/** What those a line has just named may do then. */
const whoMay = (now: RightsNow) => {
  const may = spreads(now);
  if (may === undefined) {
    return nothing;
  }
  const said = line`, who may ${may}`;
  return shorter(said, said, nothing);
};

export const duplicateLine = (
  input: Destination &
    EventNow &
    RightsNow & {
      readonly end?: string;
      readonly public_details: boolean;
      readonly start?: string;
      readonly time_zone?: string;
    }
) => {
  const { destination, destination_name } = input;
  const where =
    destination_name === undefined
      ? own("into the same calendar")
      : line`into ${shorter(own("the calendar "), nothing)}${calendarCalled(destination_name, destination)}, ${shorter(own("whose people see it"), own("seen there"))}`;
  const times = timesSaid(input);
  const details = input.public_details
    ? line`, details ${shorter(own("for all who see the calendar"), own("PUBLIC"))}`
    : nothing;
  const hasGuests = input.guests_now !== 0;
  return approvalLine(
    line`Copy ${eventOf(input)}, ${where}${times === undefined ? nothing : line`, ${times}`}${details}${hasGuests ? line`, INVITING them${whoMay(input)}` : nothing}${mails(input.send_updates, hasGuests)}${seenByAll(input.public_destination)}`,
    { account: input.account }
  );
};

const ANSWERS = {
  accepted: "YES",
  declined: "NO",
  tentative: "MAYBE",
} as const;

export const respondLine = (
  input: EventNow & {
    readonly comment?: string;
    readonly response: keyof typeof ANSWERS;
    readonly send_updates?: SendUpdates;
  }
) => {
  // "Your note is visible to all invitees" (https://support.google.com/calendar/answer/37135).
  const seen = shorter(
    own("with a note every guest can read:"),
    own("guests see note:"),
    own("all see note:")
  );
  const note =
    input.comment === undefined
      ? nothing
      : line`, ${seen} ${sized(input.comment)}`;
  return approvalLine(
    line`Answer ${own(ANSWERS[input.response])} to ${eventOf(input)}${note}. ${shorter(own("The organizer is told"), own("Organizer is told"))}${mailed(input.send_updates)}`,
    { account: input.account }
  );
};

export const quickAddLine = (input: {
  readonly account?: string | undefined;
  readonly calendar_id?: string | undefined;
  readonly calendar_name: string;
  readonly public_calendar: boolean;
  readonly send_updates?: SendUpdates;
  readonly text: string;
}) =>
  approvalLine(
    line`Make an event from ${exact(input.text)}, calendar ${calendarCalled(input.calendar_name, input.calendar_id)}. Google INVITES whoever it reads as a guest${whoMay({})}${mailed(input.send_updates)}${seenByAll(input.public_calendar)}`,
    { account: input.account }
  );
