// The lines about an event as a whole, as the person approving reads them: which one, when, in
// which calendar, what happens to it and whom that reaches. Guests who stay as they are come by
// their number; event-change-lines.ts names those a call adds or takes off.
import { moment, timesSaid } from "./span.ts";
import { calendarCalled, isMade, isSameName } from "./whose.ts";
import { quoted, whole } from "./words.ts";
import type { Line, Room } from "./words.ts";

export type SendUpdates = "all" | "externalOnly" | "none" | undefined;

/** What is said when there is room, and when there is not. */
const MAILS = {
  all: ["Google mails the guests", "Mails the guests"],
  externalOnly: [
    "Google mails guests not on Google Calendar",
    "Mails non-Google guests",
  ],
  none: ["No mails, but guests see it", "No mails, but guests see it"],
} as const;

const MAILED = {
  all: ["Google mails all guests", "Mails all guests"],
  externalOnly: [
    "Google mails only guests not on Google Calendar",
    "Mails non-Google guests",
  ],
  none: ["Google mails nobody", "Mails nobody"],
} as const;

/** Whom Google mails where nobody can say who the guests are, or they see the change anyway. */
const mailed = (send_updates: SendUpdates, { isAmple }: Room) => {
  const [full, short] = MAILED[send_updates ?? "externalOnly"];
  return `. ${isAmple ? full : short}`;
};

/** Whom Google mails: always said when anybody else is on the event, or when the call says it. */
export const mails = (
  send_updates: SendUpdates,
  hasGuests: boolean,
  room: Room
) => {
  const { isAmple } = room;
  if (!hasGuests) {
    return send_updates === undefined ? "" : mailed(send_updates, room);
  }
  const [full, short] = MAILS[send_updates ?? "externalOnly"];
  return `. ${isAmple ? full : short}`;
};

export const seenByAll = (isPublic: boolean) =>
  isPublic ? ". Calendar is PUBLIC" : "";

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

export const titled = (title: string | null, most: number) =>
  title === null || title === "" ? "without a title" : quoted(title, most);

/** Whose event it is, when it is someone else's. A calendar's own address says nothing to a person. */
const organizedBy = (organizer: string | null) => {
  if (organizer === null) {
    return "";
  }
  return isMade(organizer) ? " of another calendar" : ` by ${whole(organizer)}`;
};

const guestsIn = (guests: number | null, isAmple: boolean) => {
  if (guests === 0) {
    return "";
  }
  if (guests === null) {
    return ", with guests Google does not count";
  }
  const count = guests === 1 ? "1 guest" : `${guests} guests`;
  return isAmple ? `, with its ${count}` : `, ${count}`;
};

/** Which event a call acts on. */
export const eventOf = (
  now: EventNow,
  { isAmple, most }: Room,
  withId = true
) => {
  const title = `${titled(now.summary_now, most)}${organizedBy(now.organizer_now)}`;
  const which = now.repeats_now
    ? `ALL dates of ${title}, first ${moment(now.start_now)}`
    : `${isAmple ? "the event " : ""}${title}, ${moment(now.start_now)}`;
  return `${which}, calendar ${calendarCalled(now.calendar_name, now.calendar_id, withId)}${guestsIn(now.guests_now, isAmple)}`;
};

/** What others no longer see once such an event is gone. */
const STATUS = {
  outOfOffice: ", which tells others that the person is away",
  workingLocation: ", which tells others where the person works",
} as const;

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
    const bin = room.isAmple
      ? "The bin keeps it 30 days, maybe not all of it"
      : "Bin 30 days, maybe not all";
    return `Delete ${eventOf(input, room)}${status}${reach}. ${bin}${mails(input.send_updates, !isTheirs || input.guests_now !== 0, room)}`;
  },
});

interface Destination {
  readonly destination?: string | undefined;
  readonly destination_name?: string | undefined;
  readonly public_destination: boolean;
  readonly send_updates?: SendUpdates;
}

/** What becomes of dates changed one by one when a whole series changes is not known. */
export const losesDates = (repeats: boolean, { isAmple }: Room) =>
  repeats
    ? `. ${isAmple ? "What was changed on single dates" : "Changed dates"} may be LOST`
    : "";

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
      : "Its viewers LOSE it, new ones see it";
    const lost = room.isAmple ? "Its label may be LOST" : "Label may be LOST";
    const label = input.has_label_now ? `. ${lost}` : "";
    const isPublic =
      input.public_destination && !room.isAmple
        ? ". It is PUBLIC"
        : seenByAll(input.public_destination);
    // Two names tell the two calendars apart where room is short; one name for both does not.
    const withId =
      room.isAmple || isSameName(input.calendar_name, input.destination_name);
    return `Move ${eventOf(input, room, withId)}, to ${room.isAmple ? "the " : ""}calendar ${calendarCalled(input.destination_name, input.destination, withId)}. ${seen}${losesDates(input.repeats_now, room)}${label}${mails(input.send_updates, input.guests_now !== 0 || input.organizer_now !== null, room)}${isPublic}`;
  },
});

export const duplicateLine = (
  input: Destination &
    EventNow & {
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
        : `into ${isAmple ? "the calendar " : ""}${calendarCalled(destination_name, destination)}, ${isAmple ? "whose people see it" : "seen there"}`;
    const times = timesSaid(input);
    const when = times === undefined ? "" : `, ${times}`;
    const details = input.public_details
      ? `, details ${isAmple ? "for all who see the calendar" : "PUBLIC"}`
      : "";
    const hasGuests = input.guests_now !== 0;
    return `Copy ${eventOf(input, room)}, ${where}${when}${details}${hasGuests ? ", INVITING them" : ""}${mails(input.send_updates, hasGuests, room)}${seenByAll(input.public_destination)}`;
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
    const note =
      input.comment === undefined
        ? ""
        : `, with the note ${quoted(input.comment, room.most)}`;
    return `Answer ${ANSWERS[input.response]} to ${eventOf(input, room)}${note}. ${room.isAmple ? "The organizer is told" : "Organizer is told"}${mailed(input.send_updates, room)}`;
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
    `Make an event from ${whole(input.text)}, calendar ${calendarCalled(input.calendar_name, input.calendar_id)}. Google INVITES whoever it reads as a guest${mailed(input.send_updates, room)}${seenByAll(input.public_calendar)}`,
  tooLong: "Too long a sentence to show",
});
