// The lines about an event as a whole, as the person approving reads them: which one, when, in
// which calendar, what happens to it and whom that reaches. Guests who stay as they are come by
// their number; event-change-lines.ts names those a call adds or takes off.
import { moment, spanOf } from "./span.ts";
import { quoted, whole } from "./words.ts";
import type { Line, Room } from "./words.ts";

export type SendUpdates = "all" | "externalOnly" | "none" | undefined;

/** What is said when there is room, and when there is not. */
const MAILS = {
  all: ["Google mails the guests", "Mails the guests"],
  externalOnly: [
    "Google mails guests not on Google Calendar",
    "Mails guests not on Google",
  ],
  none: ["No mails, but guests see it", "No mails, but guests see it"],
} as const;

/** Whom Google mails, when anybody else is on the event. */
export const mails = (
  send_updates: SendUpdates,
  hasGuests: boolean,
  { isAmple }: Room
) => {
  const [full, short] = MAILS[send_updates ?? "externalOnly"];
  return hasGuests ? `. ${isAmple ? full : short}` : "";
};

export const seenByAll = (isPublic: boolean) =>
  isPublic ? ". Calendar is PUBLIC" : "";

export interface EventNow {
  readonly account?: string | undefined;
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
  return organizer.endsWith("@group.calendar.google.com")
    ? " of another calendar"
    : ` by ${whole(organizer)}`;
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
export const eventOf = (now: EventNow, { isAmple, most }: Room) => {
  const title = `${titled(now.summary_now, most)}${organizedBy(now.organizer_now)}`;
  const which = now.repeats_now
    ? `ALL dates of ${title}, first ${moment(now.start_now)}`
    : `${isAmple ? "the event " : ""}${title}, ${moment(now.start_now)}`;
  return `${which}, calendar ${quoted(now.calendar_name, most)}${guestsIn(now.guests_now, isAmple)}`;
};

export const deleteLine = (
  input: EventNow & { readonly send_updates?: SendUpdates }
): Line => ({
  account: input.account,
  says: (room) => {
    const isTheirs = input.organizer_now === null;
    const hasGuests = isTheirs && input.guests_now !== 0;
    const guests = hasGuests ? ": it goes for them too" : "";
    const reach = isTheirs ? guests : ": its organizer is told NO";
    const bin = room.isAmple
      ? ". The bin keeps it 30 days, maybe not all of it"
      : "";
    return `Delete ${eventOf(input, room)}${reach}${bin}${mails(input.send_updates, hasGuests, room)}`;
  },
});

interface Destination {
  readonly destination_name?: string | undefined;
  readonly public_destination: boolean;
  readonly send_updates?: SendUpdates;
}

export const moveLine = (
  input: Destination & EventNow & { readonly destination_name: string }
): Line => ({
  account: input.account,
  says: (room) =>
    `Move ${eventOf(input, room)}, to the calendar ${quoted(input.destination_name, room.most)}, whose people then see it${mails(input.send_updates, input.guests_now !== 0, room)}${seenByAll(input.public_destination)}`,
});

export const duplicateLine = (
  input: Destination &
    EventNow & {
      readonly end?: string;
      readonly start?: string;
      readonly time_zone?: string;
    }
): Line => ({
  account: input.account,
  says: (room) => {
    const { isAmple, most } = room;
    const { destination_name, end, start, time_zone } = input;
    const where =
      destination_name === undefined
        ? "into the same calendar"
        : `into ${isAmple ? "the calendar " : ""}${quoted(destination_name, most)}`;
    const when =
      start === undefined || end === undefined
        ? ""
        : `, ${spanOf({ end, start, time_zone }, isAmple)}`;
    const hasGuests = input.guests_now !== 0;
    // Who organizes the original is nobody the copy reaches, unless they are among its guests.
    const original = isAmple ? input : { ...input, organizer_now: null };
    return `Copy ${eventOf(original, room)}, ${where}${when}${hasGuests ? ", INVITING them" : ""}${mails(input.send_updates, hasGuests, room)}${seenByAll(input.public_destination)}`;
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
  }
): Line => ({
  account: input.account,
  says: (room) => {
    const note =
      input.comment === undefined
        ? ""
        : `, with the note ${quoted(input.comment, room.most)}`;
    return `Answer ${ANSWERS[input.response]} to ${eventOf(input, room)}${note}. The organizer is told`;
  },
});

export const quickAddLine = (input: {
  readonly account?: string | undefined;
  readonly calendar_name: string;
  readonly public_calendar: boolean;
  readonly text: string;
}): Line => ({
  account: input.account,
  says: ({ most }) =>
    `Make an event from ${whole(input.text)}, calendar ${quoted(input.calendar_name, most)}. Google INVITES whoever it reads as a guest${seenByAll(input.public_calendar)}`,
  tooLong: "Too long a sentence to show",
});
