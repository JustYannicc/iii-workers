// The lines of an event made or changed, as the person approving reads them: when it is, in which
// calendar, what changes and whom that reaches. Every field a call gives is in its line. What may go
// where room is short is marked so (`mayGo`); all else stands in every form of the line.
import {
  exact,
  line,
  linksNamed,
  mayGo,
  oddCount,
  nothing,
  own,
  shorter,
} from "person-approval/line";
import type { ElseTotals, Said } from "person-approval/line";

import { eventOf, losesDates, titled } from "./event-lines.ts";
import type { EventNow } from "./event-lines.ts";
import { ledTo, withLinks } from "./event-links.ts";
import type { LinksNow } from "./event-links.ts";
import {
  fewer,
  filesSaid,
  lookSaid,
  remindersSaid,
  repeatSaid,
  rightsSaid,
  spreads,
  textSaid,
  titleSaid,
  together,
} from "./event-parts.ts";
import type { File, Look, Remind, Rights, RightsNow } from "./event-parts.ts";
import { group, orCounted } from "./people-lines.ts";
import { mails, seenByAll, thenPublic, toPublic } from "./reached.ts";
import type { SendUpdates } from "./reached.ts";
import { spanOf, timesSaid } from "./span.ts";
import type { Span, Zone } from "./span.ts";
import { calendarCalled } from "./whose.ts";

const SEEN = {
  default: ["details as the calendar shows them", "details as the calendar"],
  // Its guests and who may change every event of the calendar still read it
  // (https://support.google.com/calendar/answer/34580).
  private: [
    "PRIVATE (only guests and who may change all events)",
    "PRIVATE (but guests, editors read it)",
    "PRIVATE (guests, editors read it)",
  ],
  public: ["details for all who see the calendar", "details PUBLIC"],
} as const;

/** Who reads its details from then on. */
const seenBy = (visibility: keyof typeof SEEN | undefined) => {
  if (visibility === undefined) {
    return;
  }
  const [full, short, fewest = short] = SEEN[visibility];
  return shorter(own(full), own(short), own(fewest));
};

/** What the guests a call invites may do that nothing else in its line says. */
const spreadSaid = (input: Rights & RightsNow) => {
  const may = spreads(input);
  return may === undefined ? undefined : line`guests may ${may}`;
};

/**
 * What is given, which where there is no room goes by its name alone: the whole call holds it. One that
 * takes something away says so in every form.
 */
const orMentioned = (
  name: Said,
  given: { readonly length: number } | undefined,
  said: Said | undefined
) =>
  said !== undefined && given !== undefined && given.length > 0
    ? mayGo(1, said, name)
    : said;
/** The same of a text whose links the line names, wherever it is cut. */
const textOrMention = (what: Said, text: string | undefined) => {
  const said = textSaid(what, text);
  return orMentioned(
    what,
    text,
    said === undefined ? undefined : linksNamed(said)
  );
};

/** What a call gives an event, new or there, that the whole call holds too. */
const givenSaid = (
  input: {
    readonly attachments?: readonly File[];
    readonly description?: string;
    readonly location?: string;
    readonly recurrence?: readonly string[];
  },
  led = ledTo(input)
) => ({
  files: orMentioned(
    line`files${oddCount((input.attachments ?? []).map(({ file_url }) => file_url))}`,
    input.attachments,
    filesSaid(input.attachments)
  ),
  repeats: orMentioned(
    own("REPEATING"),
    input.recurrence,
    repeatSaid(input.recurrence)
  ),
  texts: withLinks(
    {
      description: textOrMention(own("description"), input.description),
      location: textOrMention(own("place"), input.location),
    },
    input,
    led
  ),
});

const THE_EVENT = shorter(own("the event "), nothing);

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
): ElseTotals => {
  const { attendees = [], optional_attendees = [] } = input;
  const invited = [...attendees, ...optional_attendees];
  const { files, repeats, texts } = givenSaid(input);
  const says = (people: Said | undefined) => {
    const parts = together([
      line`Create ${mayGo(2, line`${THE_EVENT}${titled(input.summary)}`, own("an event"))}`,
      spanOf(input),
      repeats,
      line`${fewer(own("calendar"), own("in"))} ${toPublic(input.public_calendar)}${calendarCalled(input.calendar_name, input.calendar_id)}`,
      people,
      texts,
      input.meet === true ? fewer(own("Meet link"), own("Meet")) : undefined,
      files,
      rightsSaid(input),
      invited.length > 0 ? spreadSaid(input) : undefined,
      seenBy(input.visibility),
      lookSaid(input),
      remindersSaid(input.reminders),
      input.id === undefined ? undefined : line`with the id ${exact(input.id)}`,
    ]);
    return line`${parts ?? nothing}${mails(input.send_updates, invited.length > 0)}${thenPublic(input.public_calendar)}`;
  };
  return orCounted(says, {
    account: input.account,
    everyone: { invited: attendees, invitedAsOptional: optional_attendees },
    people: together([
      group(own("inviting "), attendees),
      group(own("inviting as optional "), optional_attendees),
    ]),
  });
};

interface Changes extends Look, Rights, RightsNow {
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
const changesSaid = (input: Changes, led: ReturnType<typeof ledTo>) => {
  const times = timesSaid(input);
  const seen = seenBy(input.visibility);
  const { files, repeats, texts } = givenSaid(input, led);
  return [
    input.summary === undefined
      ? undefined
      : mayGo(1, line`call it ${titleSaid(input.summary)}`, own("a new title")),
    times === undefined
      ? undefined
      : line`${shorter(own("move it"), own("move"))}: ${times}`,
    repeats,
    texts,
    seen === undefined || input.whole_series !== true
      ? seen
      : line`${seen} on ALL dates of its series`,
    files,
    input.meet === true
      ? fewer(own("Meet link if it has none"), own("Meet if none"))
      : undefined,
    input.busy === undefined
      ? undefined
      : line`shown as ${input.busy ? own("busy") : own("free")}`,
    rightsSaid(input),
    lookSaid(input),
    remindersSaid(input.reminders),
  ];
};

export const updateLine = (
  input: Changes &
    EventNow & {
      readonly add_guests?: readonly string[];
      readonly add_optional_guests?: readonly string[];
      readonly make_optional?: readonly string[];
      readonly make_required?: readonly string[];
      readonly links_now?: typeof LinksNow.Type;
      readonly may_decline?: boolean;
      readonly public_calendar: boolean;
      readonly remove_guests?: readonly string[];
      readonly send_updates?: SendUpdates;
    }
): ElseTotals => {
  const {
    add_guests = [],
    add_optional_guests = [],
    make_optional = [],
    make_required = [],
    remove_guests = [],
  } = input;
  const invited = [...add_guests, ...add_optional_guests];
  // Who is invited gets what the event says already too.
  const led = ledTo(input, input.links_now);
  const everyone = together([
    group(own("invite "), add_guests),
    group(own("invite as optional "), add_optional_guests),
    group(own("TAKE OFF "), remove_guests),
    group(own("make optional "), make_optional),
    group(own("make required "), make_required),
  ]);
  const isMoved =
    timesSaid(input) !== undefined || input.recurrence !== undefined;
  const hasGuests =
    everyone !== undefined ||
    input.guests_now !== 0 ||
    input.organizer_now !== null;
  const declines =
    input.may_decline === true
      ? line`. ${shorter(own("Google may DECLINE invitations at its new time"), own("May DECLINE invitations then"), own("May DECLINE invitations"))}`
      : nothing;
  // Google does not say whether new times keep the answers guests gave.
  const answers =
    isMoved && input.guests_now !== 0
      ? line`. ${shorter(own("Guests may have to answer again"), own("Answers may go"))}`
      : nothing;
  const says = (people: Said | undefined) => {
    const changes = together([
      people,
      invited.length > 0 ? spreadSaid(input) : undefined,
      ...changesSaid(input, led),
    ]);
    return line`Change ${eventOf(input, { start: input.start })}: ${changes ?? own("nothing else")}${losesDates(input.repeats_now && isMoved)}${declines}${mails(input.send_updates, hasGuests)}${answers}${seenByAll(input.public_calendar)}`;
  };
  return orCounted(says, {
    account: input.account,
    everyone: {
      invited: add_guests,
      invitedAsOptional: add_optional_guests,
      madeOptional: make_optional,
      madeRequired: make_required,
      takenOff: remove_guests,
    },
    people: everyone,
  });
};
