// The lines of an event made or changed, as the person approving reads them: when it is, in which
// calendar, what changes and whom that reaches. Guests a call adds or takes off are named whole.
import { eventOf, mails, seenByAll, titled } from "./event-lines.ts";
import type { EventNow, SendUpdates } from "./event-lines.ts";
import { moment, spanOf } from "./span.ts";
import type { Span } from "./span.ts";
import { quoted, whole } from "./words.ts";
import type { Line, Room } from "./words.ts";

/** People with what is done to them before the first: `invite "a@example.com"`, `"b@example.com"`. */
const group = (what: string, emailsOf: readonly string[] | undefined) =>
  (emailsOf ?? []).map((email, at) =>
    at === 0 ? `${what}${whole(email)}` : whole(email)
  );

const files = (count: number) => (count === 1 ? "1 file" : `${count} files`);

export const createLine = (
  input: Span & {
    readonly account?: string | undefined;
    readonly attachments?: readonly unknown[];
    readonly attendees?: readonly string[];
    readonly calendar_name: string;
    readonly description?: string;
    readonly location?: string;
    readonly meet?: boolean;
    readonly optional_attendees?: readonly string[];
    readonly public_calendar: boolean;
    readonly recurrence?: readonly string[];
    readonly send_updates?: SendUpdates;
    readonly summary: string;
    readonly visibility?: string;
  }
): Line => {
  const invited = [
    ...group("inviting ", input.attendees),
    ...group("inviting as optional ", input.optional_attendees),
  ];
  const attached = input.attachments?.length ?? 0;
  return {
    account: input.account,
    people: invited,
    says: (room) => {
      const { isAmple, most, people } = room;
      const parts = [
        `Create ${isAmple ? "the event " : ""}${titled(input.summary, most)}`,
        spanOf(input, isAmple),
        (input.recurrence ?? []).length > 0 && "REPEATING",
        `calendar ${quoted(input.calendar_name, most)}`,
        people !== "" && people,
        isAmple &&
          input.location !== undefined &&
          `place ${quoted(input.location, most)}`,
        isAmple &&
          input.description !== undefined &&
          `saying ${quoted(input.description, most)}`,
        isAmple && input.meet === true && "Meet link",
        attached > 0 && files(attached),
        input.visibility === "public" &&
          (isAmple ? "details for all who see the calendar" : "details PUBLIC"),
      ].filter((part) => part !== false);
      return `${parts.join(", ")}${mails(input.send_updates, invited.length > 0, room)}${seenByAll(input.public_calendar)}`;
    },
  };
};

const SEEN = {
  default: "show its details as the calendar does",
  private: "make it private",
  public: "show its details to all who see the calendar",
} as const;

interface Changes {
  readonly attachments?: readonly unknown[];
  readonly busy?: boolean;
  readonly color_id?: string;
  readonly description?: string;
  readonly end?: string;
  readonly guests_can_invite_others?: boolean;
  readonly guests_can_modify?: boolean;
  readonly guests_can_see_other_guests?: boolean;
  readonly label_id?: string;
  readonly location?: string;
  readonly meet?: boolean;
  readonly recurrence?: readonly string[];
  readonly reminders?: readonly unknown[] | null;
  readonly start?: string;
  readonly summary?: string;
  readonly time_zone?: string;
  readonly visibility?: keyof typeof SEEN;
}

/** When the event is from then on. */
const movedTo = ({ end, start, time_zone }: Changes, isAmple: boolean) => {
  if (start !== undefined && end !== undefined) {
    return `move it to ${spanOf({ end, start, time_zone }, isAmple)}`;
  }
  if (start !== undefined || end !== undefined) {
    return start === undefined
      ? `end it ${moment(end ?? "")}`
      : `start it ${moment(start)}`;
  }
  return time_zone === undefined ? undefined : `time zone ${time_zone}`;
};

/** A new text with its beginning, or only that there is one. */
const reworded = (
  what: string,
  text: string | undefined,
  { isAmple, most }: Room
) => {
  if (text === undefined) {
    return;
  }
  return isAmple ? `${what} ${quoted(text, most)}` : `new ${what}`;
};

/** What else changes, in a word each: the values are in the call, which the person can open. */
const alsoChanged = (input: Changes) => {
  const also = [
    input.recurrence !== undefined && "how it repeats",
    input.attachments !== undefined &&
      `files, then ${input.attachments.length}`,
    input.meet === true && "Meet link",
    input.busy !== undefined && "busy or free",
    [
      input.guests_can_invite_others,
      input.guests_can_modify,
      input.guests_can_see_other_guests,
    ].some((each) => each !== undefined) && "what guests may do",
    (input.color_id ?? input.label_id) !== undefined && "colour",
    input.reminders !== undefined && "reminders",
  ].filter((each) => each !== false);
  return also.length === 0 ? undefined : `change its ${also.join(", ")}`;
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
    movedTo(input, true) !== undefined || input.recurrence !== undefined;
  return {
    account: input.account,
    people: named,
    tooLong: "Too many changes to show at once",
    says: (room) => {
      const changes = [
        room.people === "" ? undefined : room.people,
        input.summary === undefined
          ? undefined
          : `call it ${quoted(input.summary, room.most)}`,
        movedTo(input, room.isAmple),
        reworded("place", input.location, room),
        reworded("description", input.description, room),
        input.visibility === undefined ? undefined : SEEN[input.visibility],
        alsoChanged(input),
      ].filter((each) => each !== undefined);
      const lost =
        input.repeats_now && isMoved
          ? `. ${room.isAmple ? "What was changed on single dates" : "Changed dates"} may be LOST`
          : "";
      const declines =
        input.may_decline === true
          ? `. ${room.isAmple ? "Google may DECLINE invitations at its new time" : "May DECLINE invitations then"}`
          : "";
      const hasGuests = named.length > 0 || input.guests_now !== 0;
      return `Change ${eventOf(input, room)}: ${changes.join(", ")}${lost}${declines}${mails(input.send_updates, hasGuests, room)}${seenByAll(input.public_calendar)}`;
    },
  };
};
