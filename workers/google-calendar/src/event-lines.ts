// The lines about an event as a whole, as the person approving reads them: which one, when, in
// which calendar, what happens to it and whom that reaches. Guests who stay as they are come by
// their number; event-change-lines.ts names those a call adds or takes off.
import {
  count,
  exact,
  line,
  mayGo,
  nothing,
  own,
  shorter,
} from "person-approval/line";

import { hasSpare, sized, spreads } from "./event-parts.ts";
import type { RightsNow } from "./event-parts.ts";
import { moment, timesSaid } from "./span.ts";
import { calendarCalled, isMade, isSameName } from "./whose.ts";
import { quoted, textOf, whole } from "./words.ts";
import type { Line, Room } from "./words.ts";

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

/**
 * What the bin has of an event of the calendar's own. Guests of one it gives back have to answer
 * again (https://support.google.com/calendar/answer/37113).
 */
const keptInBin = (hasGuests: boolean, room: Room) => {
  const { isAmple } = room;
  if (!isAmple) {
    const short = "Bin 30 days, maybe not all";
    return hasGuests && hasSpare(room)
      ? `${short}, guests then answer again`
      : short;
  }
  const kept = "The bin keeps it 30 days, maybe not all of it";
  return hasGuests ? `${kept}, and guests then answer again` : kept;
};

/**
 * An event made on a calendar the person may not change does not show in their bin
 * (https://support.google.com/calendar/answer/37113).
 */
const notInBin = ({ isAmple }: Room) =>
  isAmple ? "The bin may not have it afterwards" : "Maybe not in the bin";

export const deleteLine = (
  input: EventNow & {
    readonly send_updates?: SendUpdates;
    readonly status_now: keyof typeof STATUS | null;
  }
): Line => ({
  account: input.account,
  says: (room) => {
    const isTheirs = input.organizer_now === null;
    const guests = input.guests_now === 0 ? "" : ": it goes for them too";
    const declines = room.isAmple
      ? ": its organizer is told NO"
      : ": organizer told NO";
    const reach = isTheirs ? guests : declines;
    const status = input.status_now === null ? "" : STATUS[input.status_now];
    const bin = isTheirs
      ? keptInBin(input.guests_now !== 0, room)
      : notInBin(room);
    return `Delete ${textOf(eventOf(input), room)}${status}${reach}. ${bin}${textOf(mails(input.send_updates, !isTheirs || input.guests_now !== 0), room)}`;
  },
});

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
): Line => ({
  account: input.account,
  says: (room) => {
    const seen = room.isAmple
      ? "Those who see only the first LOSE sight of it, those of the second then see it"
      : "Old viewers LOSE it, new see it";
    const label = room.isAmple
      ? ". Its label may be LOST"
      : ". Label may be LOST";
    const lost = `${textOf(losesDates(input.repeats_now), room)}${input.has_label_now ? label : ""}`;
    // Both in one where room is short.
    const both =
      input.repeats_now && input.has_label_now && !room.isAmple
        ? ". Changed dates, label may be LOST"
        : lost;
    const isPublic =
      input.public_destination && !room.isAmple
        ? ". It is PUBLIC"
        : textOf(seenByAll(input.public_destination), room);
    // Two names tell the two calendars apart where room is short; one name for both does not.
    const withId =
      room.isAmple || isSameName(input.calendar_name, input.destination_name);
    return `Move ${textOf(eventOf(input, withId), room)}, to ${room.isAmple ? "the " : ""}calendar ${textOf(calendarCalled(input.destination_name, input.destination, withId), room)}, ${room.isAmple ? "which then organizes it" : "new organizer"}. ${seen}${both}${textOf(mails(input.send_updates, input.guests_now !== 0 || input.organizer_now !== null), room)}${isPublic}`;
  },
});

/** What those a line has just named may do then. */
const whoMay = (now: RightsNow, room: Room) => {
  const may = spreads(now);
  return may === undefined || !hasSpare(room)
    ? ""
    : `, who may ${textOf(may, room)}`;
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
): Line => ({
  account: input.account,
  says: (room) => {
    const { isAmple } = room;
    const { destination, destination_name } = input;
    const where =
      destination_name === undefined
        ? "into the same calendar"
        : `into ${isAmple ? "the calendar " : ""}${textOf(calendarCalled(destination_name, destination), room)}, ${isAmple ? "whose people see it" : "seen there"}`;
    const times = timesSaid(input);
    const when = times === undefined ? "" : `, ${textOf(times, room)}`;
    const details = input.public_details
      ? `, details ${isAmple ? "for all who see the calendar" : "PUBLIC"}`
      : "";
    const hasGuests = input.guests_now !== 0;
    return `Copy ${textOf(eventOf(input), room)}, ${where}${when}${details}${hasGuests ? `, INVITING them${whoMay(input, room)}` : ""}${textOf(mails(input.send_updates, hasGuests), room)}${textOf(seenByAll(input.public_destination), room)}`;
  },
});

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
): Line => ({
  account: input.account,
  says: (room) => {
    // "Your note is visible to all invitees" (https://support.google.com/calendar/answer/37135).
    // Who reads it is said however little room there is.
    const short = hasSpare(room) ? "guests see note:" : "all see note:";
    const seen = room.isAmple ? "with a note every guest can read:" : short;
    const note =
      input.comment === undefined
        ? ""
        : `, ${seen} ${quoted(input.comment, room.most)}`;
    return `Answer ${ANSWERS[input.response]} to ${textOf(eventOf(input), room)}${note}. ${room.isAmple ? "The organizer is told" : "Organizer is told"}${textOf(mailed(input.send_updates), room)}`;
  },
});

export const quickAddLine = (input: {
  readonly account?: string | undefined;
  readonly calendar_id?: string | undefined;
  readonly calendar_name: string;
  readonly public_calendar: boolean;
  readonly send_updates?: SendUpdates;
  readonly text: string;
}): Line => ({
  account: input.account,
  says: (room) =>
    `Make an event from ${whole(input.text)}, calendar ${textOf(calendarCalled(input.calendar_name, input.calendar_id), room)}. Google INVITES whoever it reads as a guest${whoMay({}, room)}${textOf(mailed(input.send_updates), room)}${textOf(seenByAll(input.public_calendar), room)}`,
  tooLong: "Too long a sentence to show",
});
