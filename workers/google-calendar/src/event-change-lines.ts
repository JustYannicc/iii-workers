// The lines of an event made or changed, as the person approving reads them: when it is, in which
// calendar, what changes and whom that reaches. Every field a call gives is in its line.
import {
  eventOf,
  losesDates,
  mails,
  seenByAll,
  titled,
} from "./event-lines.ts";
import type { EventNow, SendUpdates } from "./event-lines.ts";
import {
  filesSaid,
  hasSpare,
  lookSaid,
  remindersSaid,
  repeatSaid,
  rightsSaid,
  textSaid,
} from "./event-parts.ts";
import type { File, Look, Remind, Rights } from "./event-parts.ts";
import { spanOf, timesSaid } from "./span.ts";
import type { Span, Zone } from "./span.ts";
import { calendarCalled } from "./whose.ts";
import { quoted, whole } from "./words.ts";
import type { Line, Room } from "./words.ts";

/** People with what is done to them before the first: `invite "a@example.com"`, `"b@example.com"`. */
const group = (what: string, emailsOf: readonly string[] | undefined) =>
  (emailsOf ?? []).map((email, at) =>
    at === 0 ? `${what}${whole(email)}` : whole(email)
  );

const SEEN = {
  default: ["details as the calendar shows them", "details as the calendar"],
  // Its guests and who may change every event of the calendar still read it
  // (https://support.google.com/calendar/answer/34580).
  private: ["PRIVATE (only guests and who may change all events)", "PRIVATE"],
  public: ["details for all who see the calendar", "details PUBLIC"],
} as const;

/** Who reads its details from then on. */
const seenBy = (
  visibility: keyof typeof SEEN | undefined,
  { isAmple }: Room
) => {
  if (visibility === undefined) {
    return;
  }
  const [full, short] = SEEN[visibility];
  return isAmple ? full : short;
};

const isSaid = (part: string | undefined) => part !== undefined && part !== "";

const invitingSaid = (room: Room) => {
  const said = room.isAmple ? "guests may invite others" : "guests may invite";
  return hasSpare(room) ? said : undefined;
};

/**
 * Whether guests may invite others because the call does not say: Google lets them unless told not to
 * (https://developers.google.com/workspace/calendar/api/v3/reference/events#guestsCanInviteOthers).
 */
const maySpread = ({ guests_can_invite_others, guests_can_modify }: Rights) =>
  guests_can_invite_others === undefined && guests_can_modify !== true;

export const createLine = (
  input: Look &
    Rights &
    Span & {
      readonly account?: string | undefined;
      readonly attachments?: readonly File[];
      readonly attendees?: readonly string[];
      readonly calendar_id?: string | undefined;
      readonly calendar_name: string;
      readonly description?: string;
      readonly id?: string;
      readonly location?: string;
      readonly meet?: boolean;
      readonly optional_attendees?: readonly string[];
      readonly public_calendar: boolean;
      readonly recurrence?: readonly string[];
      readonly reminders?: readonly Remind[];
      readonly send_updates?: SendUpdates;
      readonly summary: string;
      readonly visibility?: keyof typeof SEEN;
    }
): Line => {
  const invited = [
    ...group("inviting ", input.attendees),
    ...group("inviting as optional ", input.optional_attendees),
  ];
  return {
    account: input.account,
    people: invited,
    says: (room) => {
      const { isAmple, most, people } = room;
      const parts = [
        `Create ${isAmple ? "the event " : ""}${titled(input.summary, most)}`,
        spanOf(input),
        repeatSaid(input.recurrence),
        `calendar ${calendarCalled(input.calendar_name, input.calendar_id)}`,
        people,
        textSaid("place", input.location, most),
        textSaid("description", input.description, most),
        input.meet === true ? "Meet link" : undefined,
        filesSaid(input.attachments, most),
        rightsSaid(input, room),
        invited.length > 0 && maySpread(input) ? invitingSaid(room) : undefined,
        seenBy(input.visibility, room),
        lookSaid(input),
        remindersSaid(input.reminders),
        input.id === undefined ? undefined : `with the id ${whole(input.id)}`,
      ].filter(isSaid);
      return `${parts.join(", ")}${mails(input.send_updates, invited.length > 0, room)}${seenByAll(input.public_calendar)}`;
    },
  };
};

interface Changes extends Look, Rights {
  readonly attachments?: readonly File[];
  readonly busy?: boolean;
  readonly description?: string;
  readonly end?: string;
  readonly end_time_zone?: Zone;
  readonly location?: string;
  readonly meet?: boolean;
  readonly recurrence?: readonly string[];
  readonly reminders?: readonly Remind[] | null;
  readonly start?: string;
  readonly summary?: string;
  readonly time_zone?: Zone;
  readonly visibility?: keyof typeof SEEN;
  readonly whole_series?: boolean;
}

/** Everything the call changes beside the guests, with what it becomes. */
const changesSaid = (input: Changes, room: Room) => {
  const { most } = room;
  const times = timesSaid(input);
  const seen = seenBy(input.visibility, room);
  return [
    input.summary === undefined
      ? undefined
      : `call it ${quoted(input.summary, most)}`,
    times === undefined
      ? undefined
      : `${room.isAmple ? "move it" : "move"}: ${times}`,
    repeatSaid(input.recurrence),
    textSaid("place", input.location, most),
    textSaid("description", input.description, most),
    seen === undefined || input.whole_series !== true
      ? seen
      : `${seen} on ALL dates of its series`,
    filesSaid(input.attachments, most),
    input.meet === true ? "Meet link if it has none" : undefined,
    input.busy === undefined
      ? undefined
      : `shown as ${input.busy ? "busy" : "free"}`,
    rightsSaid(input, room),
    lookSaid(input),
    remindersSaid(input.reminders),
  ].filter(isSaid);
};

export const updateLine = (
  input: Changes &
    EventNow & {
      readonly add_guests?: readonly string[];
      readonly add_optional_guests?: readonly string[];
      readonly make_optional?: readonly string[];
      readonly make_required?: readonly string[];
      readonly may_decline?: boolean;
      readonly public_calendar: boolean;
      readonly remove_guests?: readonly string[];
      readonly send_updates?: SendUpdates;
    }
): Line => {
  const named = [
    ...group("invite ", input.add_guests),
    ...group("invite as optional ", input.add_optional_guests),
    ...group("TAKE OFF ", input.remove_guests),
    ...group("make optional ", input.make_optional),
    ...group("make required ", input.make_required),
  ];
  const isMoved =
    timesSaid(input) !== undefined || input.recurrence !== undefined;
  return {
    account: input.account,
    people: named,
    tooLong: "Too many changes to show at once",
    says: (room) => {
      const changes = [room.people, ...changesSaid(input, room)].filter(isSaid);
      const declines =
        input.may_decline === true
          ? `. ${room.isAmple ? "Google may DECLINE invitations at its new time" : "May DECLINE invitations then"}`
          : "";
      const hasGuests =
        named.length > 0 ||
        input.guests_now !== 0 ||
        input.organizer_now !== null;
      // Google does not say whether new times keep the answers guests gave.
      const answers =
        isMoved && input.guests_now !== 0
          ? `. ${room.isAmple ? "Guests may have to answer again" : "Answers may go"}`
          : "";
      return `Change ${eventOf(input, room)}: ${changes.join(", ")}${losesDates(input.repeats_now && isMoved, room)}${declines}${mails(input.send_updates, hasGuests, room)}${answers}${seenByAll(input.public_calendar)}`;
    },
  };
};
