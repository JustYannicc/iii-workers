/* oxlint-disable max-classes-per-file -- how a write refuses, a few lines each. */
// How a write that runs refuses what belongs to one that asks, and how one that asks holds a call
// to what the person read. No failure says a person's words, an address or a calendar's id: a
// failure ends up in traces, and the caller has them.
import { Id } from "connect/service";
import { Effect, Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import {
  describeContract,
  NeedsPersonApproval,
} from "person-approval/contract";

import {
  account,
  BadTimes,
  calendarId,
  Failure,
  NotThatEvent,
  Version,
  WriteFailure,
} from "./common.ts";
import { LinksNow } from "./event-links.ts";
import type { RightsNow } from "./event-parts.ts";
import { isReal } from "./shapes.ts";
import { isLocal, isNamed } from "./span.ts";
import type { Span } from "./span.ts";

const WHY = {
  anothers_primary:
    "the calendar is somebody else's primary one, or nobody can tell whose it is, and what changes is in their day",
  declines:
    "it declines invitations, or could decline others at its new time, and their organizers are told",
  guests:
    "somebody else is on the event or would be, or Google does not say, and what changes is seen by them",
  hides_details:
    "somebody else has access to the calendar, or Google does not say who has, and they could no longer read its details",
  labels:
    "a label left out is taken off every event that has it, and Google does not say that it comes back; or Google does not say which labels the calendar has, or it has none with an id this call names",
  not_made_again:
    "Google made it from a mail or a contact, and it could not be made again",
  other_calendar:
    "somebody else has access to the calendar it is in or the one it goes to, or Google does not say who has, and they would lose sight of it or see it for the first time",
  public_calendar:
    "everyone on the internet can see the calendar, or Google does not say whether they can",
  public_event:
    "its details would show to people who cannot read them now, or see only busy times",
  series:
    "the event repeats, and what was changed on single dates of it could be lost, or changes with it",
  status: "it tells others that the person is away, or where they work",
  working_hours: "working hours show others when the person is available",
} as const;

/** What a write that runs leaves to one that asks: refused before anything is changed. */
export class AsksFirst extends Schema.TaggedError<AsksFirst>()("AsksFirst", {
  function_id: Schema.String.annotate({
    description:
      "The function that does it, once the person approved exactly that call.",
  }),
  guests_now: Schema.optionalKey(
    Schema.NullOr(Schema.Int).annotate({
      description:
        "How many are on the event beside the account, as function_id takes it; null when Google leaves some out.",
    })
  ),
  reason: Schema.Literals([
    "anothers_primary",
    "declines",
    "guests",
    "hides_details",
    "labels",
    "not_made_again",
    "other_calendar",
    "public_calendar",
    "public_event",
    "series",
    "status",
    "working_hours",
  ]),
}) {
  override get message() {
    return `Nothing was changed: ${WHY[this.reason]}. ${this.function_id} does it, once the person approved exactly that call.`;
  }
}

/** Fails with AsksFirst when `asks`. */
export const leftTo = (
  { id }: { readonly id: string },
  reason: AsksFirst["reason"],
  asks: boolean
) =>
  asks ? Effect.fail(new AsksFirst({ function_id: id, reason })) : Effect.void;

const NOT_SO = {
  declines:
    "declines invitations and gets a new time, or does not, otherwise than this call says",
  other_guests:
    "has another number of guests than this call says, hides some of them, or does not have, or has already, a guest it changes",
  same_name:
    "shares its name with another number of calendars in the account's list than this call says, names given to them there counted, or Google does not say (called_so_now)",
  status_or_not:
    "tells others that the person is away or where they work, or does not, otherwise than this call says",
  guest_rights:
    "lets its guests change it or invite others, or does not, otherwise than this call says",
  label_or_not: "has a label, or has none, otherwise than this call says",
  links: "leads elsewhere with its links than this call says",
  one_date:
    "is one date of a repeating event, or not, otherwise than this call says",
  other_labels:
    "would lose other labels than this call says, has no label this call names, or calls it otherwise, or Google does not say which it has (labels_gone is null then)",
  other_name: "is called otherwise than this call says",
  other_organizer: "is organized by someone else than this call says",
  other_owner: "belongs to someone else than this call says",
  other_role: "gives another role than this call says",
  other_time: "starts at another time than this call says",
  public_details:
    "shows its details to everyone who sees the calendar, or does not, otherwise than this call says",
  public_or_not:
    "can be seen by everyone on the internet, or not, otherwise than this call says",
  repeats_or_not: "repeats, or does not, otherwise than this call says",
} as const;

/** An approved call names something other than what the person read. Nothing was changed. */
export class NotWhatWasApproved extends Schema.TaggedError<NotWhatWasApproved>()(
  "NotWhatWasApproved",
  {
    reason: Schema.Literals([
      "declines",
      "guest_rights",
      "label_or_not",
      "links",
      "one_date",
      "other_guests",
      "other_labels",
      "other_name",
      "other_organizer",
      "other_owner",
      "other_role",
      "other_time",
      "public_details",
      "public_or_not",
      "repeats_or_not",
      "same_name",
      "status_or_not",
    ]),
    what: Schema.Literals(["calendar", "event", "sharing rule"]),
  }
) {
  override get message() {
    return `Nothing was changed: the ${this.what} ${NOT_SO[this.reason]}. Read it again and ask with what it says now.`;
  }
}

/** Fails with NotWhatWasApproved unless `holds`. */
export const heldTo = (
  what: NotWhatWasApproved["what"],
  reason: NotWhatWasApproved["reason"],
  holds: boolean
) =>
  holds ? Effect.void : Effect.fail(new NotWhatWasApproved({ reason, what }));

/** What a write that runs, and leaves some of it to one that asks, can fail with. */
export const RunFailure = Schema.Union([WriteFailure, AsksFirst]);

/** What a function that asks the person can fail with. */
export const SendFailure = Schema.Union([
  Failure,
  NeedsPersonApproval,
  NotWhatWasApproved,
]);

/** The same for one about an event, which may be gone, or given times that make none. */
export const EventSendFailure = Schema.Union([
  SendFailure,
  BadTimes,
  NotThatEvent,
]);

/** What every function that waits for the person says of it. */
export const ASKS = "It runs only after the person approves exactly this call.";

/** What an update that runs says of what it replaces. */
export const HANDS_BACK =
  "What it replaces comes back as before: give that back to undo it, and read it first when it matters, since an answer that is lost loses it too.";

/** The name of a calendar, which the person reads when approving. */
export const nameNow = Schema.String.annotate({
  description:
    "The calendar's own name: calendar_name in google-calendar::calendars::list, or summary in google-calendar::calendars::get. The person reads it when approving, and nothing changes when it is called otherwise.",
});

/** The calendar a call acts on, by its id and by its name. */
export const onCalendar = {
  account,
  calendar_id: calendarId,
  calendar_name: nameNow,
};

const EVERYONE =
  "can be seen by everyone on the internet, if only its busy times: google-calendar::acl::list has a default rule, or the account cannot read the rules. The person reads it when approving, and nothing changes when it is otherwise.";
export const publicCalendar = Schema.Boolean.annotate({
  description: `Whether the calendar ${EVERYONE}`,
});
export const publicDestination = Schema.Boolean.annotate({
  description: `Whether the calendar it goes to ${EVERYONE}`,
});

const READ =
  "The person reads it when approving, and nothing changes when it is otherwise.";
export const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const guestsNow = (more: string) =>
  Schema.NullOr(Count).annotate({
    description: `How many are on the event beside the calendar's own person, rooms and an organizer among the guests included: its attendees whose self is false; null when attendees_omitted is true.${more} ${READ}`,
  });

/** The event a call acts on: its id, and what the person knows it by. */
export const onEvent = {
  ...onCalendar,
  guests_now: guestsNow(""),
  id: Id.annotate({ description: "The event's id." }),
  organizer_now: Schema.NullOr(Schema.String).annotate({
    description: `Its organizer when that is someone else (organizer_self is false), as google-calendar::events::get gives it, or unknown when it gives none; null for an event of the calendar's own. ${READ}`,
  }),
  repeats_now: Schema.Boolean.annotate({
    description: `Whether the id is a whole repeating event's, so every date of it is meant: its recurrence is not empty. ${READ}`,
  }),
  start_now: Schema.String.check(
    Schema.isPattern(
      /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/u
    ),
    isReal
  ).annotate({
    description: `When it starts now: the start (with its offset) or start_date google-calendar::events::get gives. ${READ}`,
  }),
  summary_now: Schema.NullOr(Schema.String).annotate({
    description: `Its title now; null when it has none. ${READ}`,
  }),
  version: Version.annotate({
    description:
      "The version these were read from, as google-calendar::events::get gives it. Once somebody changed the event since, also while the person decides, nothing is done; a guest's answer is no such change.",
  }),
};

/** The same where a call acts on every date of a repeating event, also those changed one by one. */
export const onWholeEvent = {
  ...onEvent,
  guests_now: guestsNow(
    " For a whole repeating event, guests of single dates count too, each once: google-calendar::events::list with its ical_uid gives those dates, and AsksFirst the number."
  ),
};

/** What the guests of an event may do now, where a call's line depends on it. */
export const guestRightsNow = (when: string) => ({
  guests_can_invite_others_now: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: `The event's guests_can_invite_others now, as google-calendar::events::get gives it: given exactly when ${when}. ${READ}`,
    })
  ),
  guests_can_modify_now: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: `The event's guests_can_modify now: given exactly when ${when}. Guests who may change it may invite others and see each other, whatever is set. ${READ}`,
    })
  ),
});

/** Where the links of what an event says lead, where a call's line depends on it. */
export const eventLinksNow = (when: string) => ({
  links_now: Schema.optionalKey(
    LinksNow.annotate({
      description: `Where the links lead that its description, its place and its files hold now: links of google-calendar::events::get, as it is. Given exactly when ${when}, who get all three. ${READ}`,
    })
  ),
});
/** Refuses a call without it where its line needs it, or with it where the line has no use for it. */
export const saysLinks = <
  A extends { readonly links_now?: typeof LinksNow.Type },
>(
  when: string,
  needs: (input: A) => boolean
) =>
  Schema.makeFilter((input: A) =>
    (input.links_now !== undefined) === needs(input)
      ? true
      : `give links_now, the links of google-calendar::events::get, exactly when ${when}`
  );

/** Refuses a call without them where its line needs them, or with them where the line has no use for them. */
export const saysGuestRights = <A extends RightsNow>(
  when: string,
  needs: (input: A) => boolean
) =>
  Schema.makeFilter((input: A) =>
    [input.guests_can_invite_others_now, input.guests_can_modify_now].every(
      (each) => (each !== undefined) === needs(input)
    )
      ? true
      : `give guests_can_invite_others_now and guests_can_modify_now exactly when ${when}`
  );

/** At least one of the fields a change names: an approved call that does nothing misleads. */
export const changesSomething = <A extends object>(
  ...names: readonly (keyof A & string)[]
) =>
  Schema.makeFilter((input: A) =>
    names.some((name) => input[name] !== undefined)
      ? true
      : `give at least one of ${names.join(", ")}`
  );

/** Refuses a local time whose zone the call does not name: the person could not tell when it is. */
export const namesItsZone = Schema.makeFilter(
  (input: Partial<Span> & { readonly recurrence?: readonly string[] }) => {
    const { end, end_time_zone = input.time_zone, start, time_zone } = input;
    const isTimed = [start, end].some((time) => time?.includes("T") === true);
    const repeats = isTimed && (input.recurrence ?? []).length > 0;
    const isMissing =
      ((isLocal(start) || repeats) && !isNamed(time_zone)) ||
      (isLocal(end) && !isNamed(end_time_zone));
    return isMissing
      ? "give time_zone: the person reads local times, and those of an event that repeats, with their time zone"
      : true;
  }
);

/** The function that says a contract's line, with that line: both from the same `asked`. */
export const describedBy = <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  {
    described,
    line,
  }: {
    readonly described: Schema.Codec<I, unknown>;
    readonly line: (input: I) => string;
  }
) =>
  Object.assign(describeContract({ ...contract, input: described }), { line });
