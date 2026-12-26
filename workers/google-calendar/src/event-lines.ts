// The lines about an event as a whole, as the person approving reads them: which one, when, in
// which calendar, what happens to it and whom that reaches. Guests who stay as they are come by
// their number; event-change-lines.ts names those a call adds or takes off.
import {
  address,
  approvalLine,
  count,
  exact,
  line,
  mayGo,
  nothing,
  own,
  shorter,
} from "person-approval/line";
import type { Said } from "person-approval/line";

import { ledTo, linksSaid } from "./event-links.ts";
import type { LinksNow } from "./event-links.ts";
import { fewer, sized, spreads, titleSaid } from "./event-parts.ts";
import type { RightsNow } from "./event-parts.ts";
import { mailed, mails, thenPublic, toPublic } from "./reached.ts";
import type { SendUpdates } from "./reached.ts";
import { dayBeside, moment, timesSaid } from "./span.ts";
import { calendarCalled, isMade } from "./whose.ts";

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
  title === null || title === "" ? own("without a title") : titleSaid(title);

/** Whose event it is, when it is someone else's. A calendar's own address says nothing to a person. */
const organizedBy = (organizer: string | null) => {
  if (organizer === null) {
    return nothing;
  }
  return isMade(organizer)
    ? own(" of another calendar")
    : line` by ${address(organizer)}`;
};

const guestsIn = (guests: number | null) => {
  if (guests === 0) {
    return nothing;
  }
  if (guests === null) {
    return fewer(
      own(", with guests Google does not count"),
      own(", uncounted guests")
    );
  }
  const many = count(guests, "guest");
  return shorter(line`, with its ${many}`, line`, ${many}`);
};

/**
 * Which event a call acts on. `guests` is for a line that says of them itself how many there are, and
 * `start` for one that says another start, beside which the hour it had may go.
 */
export const eventOf = (
  now: EventNow,
  {
    guests = guestsIn(now.guests_now),
    start: next,
  }: { readonly guests?: Said; readonly start?: string | undefined } = {}
) => {
  const title = line`${mayGo(2, titled(now.summary_now), own("an event"))}${organizedBy(now.organizer_now)}`;
  const at = moment(now.start_now);
  const start = mayGo(2, at, dayBeside(now.start_now, next) ?? at);
  const which = now.repeats_now
    ? line`ALL dates of ${title}${fewer(own(", first"), own(" from"))} ${start}`
    : line`${shorter(own("the event "), nothing)}${title}, ${start}`;
  return line`${which}, ${fewer(own("calendar"), own("in"))} ${calendarCalled(now.calendar_name, now.calendar_id)}${guests}`;
};

/** What others no longer see once such an event is gone. */
const STATUS = {
  outOfOffice: fewer(
    own(", which tells others that the person is away"),
    own(", shows absence")
  ),
  workingLocation: fewer(
    own(", which tells others where the person works"),
    own(", shows workplace")
  ),
};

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
    ? line`${BIN}${shorter(own(", and guests then answer again"), own(", guests then answer again"), own("; guests answer again"))}`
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
  const them = guestsIn(input.guests_now);
  const goes = hasGuests ? own(": it goes for them too") : nothing;
  const declines = shorter(
    own(": its organizer is told NO"),
    own(": organizer told NO")
  );
  const status = input.status_now === null ? nothing : STATUS[input.status_now];
  const event = isTheirs
    ? fewer(
        line`${eventOf(input)}${status}${goes}`,
        line`${eventOf(input, { guests: nothing })}${status}${hasGuests ? line`${them} LOSE it too` : nothing}`
      )
    : line`${eventOf(input)}${status}${declines}`;
  return approvalLine(
    line`Delete ${event}. ${isTheirs ? keptInBin(hasGuests) : NOT_IN_BIN}${mails(input.send_updates, !isTheirs || hasGuests)}`,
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
    ? shorter(
        own(". What was changed on single dates may be LOST"),
        own(". Changed dates may be LOST"),
        own(". May LOSE changed dates")
      )
    : nothing;

/** The same with the label a moved event has, both in one where room is short. */
const losesByMoving = (repeats: boolean, hasLabel: boolean) => {
  if (!hasLabel) {
    return losesDates(repeats);
  }
  const label = shorter(
    own(". Its label may be LOST"),
    own(". Label may be LOST"),
    own(". May LOSE its label")
  );
  return repeats
    ? shorter(
        line`${losesDates(repeats)}${label}`,
        own(". Changed dates, label may be LOST"),
        own(". May LOSE changed dates, label")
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
  const { destination, destination_name } = input;
  const to = line`${shorter(own("the calendar "), own("calendar "), nothing)}${toPublic(input.public_destination)}${calendarCalled(destination_name, destination)}`;
  const then = shorter(
    own(
      "which then organizes it. Those who see only the first LOSE sight of it, those of the second then see it"
    ),
    own("new organizer. Old viewers LOSE it, new see it"),
    own("new organizer and viewers; old LOSE it")
  );
  return approvalLine(
    line`Move ${eventOf(input)}, to ${to}, ${then}${losesByMoving(input.repeats_now, input.has_label_now)}${mails(input.send_updates, input.guests_now !== 0 || input.organizer_now !== null)}${thenPublic(input.public_destination)}`,
    { account: input.account }
  );
};

/** What those a line has just named may do then. */
const whoMay = (now: RightsNow) => {
  const may = spreads(now);
  return may === undefined ? nothing : line`, who may ${may}`;
};

export const duplicateLine = (
  input: Destination &
    EventNow &
    RightsNow & {
      readonly end?: string;
      readonly links_now?: typeof LinksNow.Type;
      readonly public_details: boolean;
      readonly start?: string;
      readonly time_zone?: string;
    }
) => {
  const { destination, destination_name } = input;
  const target = line`${toPublic(input.public_destination)}${calendarCalled(destination_name ?? "", destination)}`;
  const where =
    destination_name === undefined
      ? line`${fewer(own("into the same "), own("same "))}${toPublic(input.public_destination)}calendar`
      : shorter(
          line`into the calendar ${target}, whose people see it`,
          line`into ${target}, seen there`,
          line`shown in ${target}`
        );
  const times = timesSaid(input);
  const details = input.public_details
    ? line`, details ${shorter(own("for all who see the calendar"), own("PUBLIC"))}`
    : nothing;
  const hasGuests = input.guests_now !== 0;
  // The copy has the clock the call gives it: which event it is of, the day says.
  const isBeside = dayBeside(input.start_now, input.start) !== undefined;
  const copied = fewer(
    eventOf(input),
    eventOf(
      isBeside ? { ...input, start_now: input.start_now.slice(0, 10) } : input,
      { guests: nothing }
    )
  );
  const may = spreads(input);
  const inviting = fewer(
    line`, INVITING them${whoMay(input)}`,
    line`${guestsIn(input.guests_now)} INVITED${may === undefined ? nothing : line`, may ${may}`}`
  );
  // They get what the event says.
  const links = linksSaid(ledTo({}, input.links_now));
  return approvalLine(
    line`Copy ${copied}, ${where}${times === undefined ? nothing : line`, ${times}`}${details}${hasGuests ? inviting : nothing}${links === undefined ? nothing : line`, ${links}`}${mails(input.send_updates, hasGuests)}${thenPublic(input.public_destination)}`,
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
    line`${fewer(own("Make an event"), own("Event"))} from ${exact(input.text)}, ${fewer(own("calendar"), own("in"))} ${toPublic(input.public_calendar)}${calendarCalled(input.calendar_name, input.calendar_id)}. ${fewer(own("Google INVITES whoever it reads as a guest"), own("INVITES whom Google reads as guests"))}${whoMay({})}${mailed(input.send_updates)}${thenPublic(input.public_calendar)}`,
    { account: input.account }
  );
