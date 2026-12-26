// Changing an event: only the fields given change. Google merges a patch's objects into what is
// there and replaces its lists, so every change looks at the event first, which also says whether
// anybody else is on it.
import { randomUUID } from "node:crypto";

import { given } from "connect/service";
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { heldTo, leftTo } from "./asks.ts";
import { BadTimes, ChangedMeanwhile, SENT_TO } from "./common.ts";
import { describeUpdateAny, updateAnyEvent } from "./event-asks-contracts.ts";
import { replaced, visibilityNow } from "./event-before.ts";
import { updateEvent } from "./event-contracts.ts";
import { extrasBody, extrasQuery } from "./event-extras.ts";
import type { guestsElsewhere } from "./event-extras.ts";
import { guestsThen, lostBy } from "./event-guests.ts";
import type { GuestChanges } from "./event-guests.ts";
import {
  areLinksAsRead,
  areRightsAsRead,
  isTheirOwnWhole,
  isWholeAsRead,
  readToChange,
  sendFor,
  stillAs,
} from "./event-now.ts";
import { remindersOf } from "./events.ts";
import {
  declinesOf,
  eventsAt,
  GoogleEvent,
  PRIMARY,
  statusOf,
  toEvent,
} from "./google.ts";
import { service } from "./service.ts";
import {
  isCalled,
  isPublicAs,
  notAnothersPrimary,
  notPublic,
  onlyTheirs,
} from "./sharing.ts";
import { isNamed as isNamedZone } from "./span.ts";
import { takesAll } from "./takes.ts";
import { calendarZone, meetRequest, timesOf } from "./times.ts";

type Asked = typeof updateEvent.input.Type;
type Input = Omit<Asked, keyof ReturnType<typeof guestsElsewhere>>;

/** The call without the guest fields, and whether it gives any of them. */
const withoutGuestFields = ({
  add_guests,
  add_optional_guests,
  attendees,
  make_optional,
  make_required,
  optional_attendees,
  remove_guests,
  ...input
}: Asked) => ({
  input,
  isGiven: [
    add_guests,
    add_optional_guests,
    attendees,
    make_optional,
    make_required,
    optional_attendees,
    remove_guests,
  ].some((each) => each !== undefined),
});

const transparencyOf = (busy: boolean) => (busy ? "opaque" : "transparent");

const movesIt = (input: Input) =>
  input.start !== undefined ||
  input.end !== undefined ||
  input.end_time_zone !== undefined ||
  input.time_zone !== undefined;

/** Whether the change moves the event or its dates. */
const changesTimes = (input: Input) =>
  movesIt(input) || input.recurrence !== undefined;

const WHICH = ["account", "calendar_id", "id", "version"];
/** What Google keeps for each account by itself. */
const OWN_VIEW = new Set([...WHICH, "reminders"]);
/** That, and what guests do not see: the event's look in this calendar. */
const NOT_SEEN = new Set([...OWN_VIEW, "color_id", "label_id"]);

/** Whether the call changes nothing beside these fields. */
const changesOnly = (input: Input, fields: ReadonlySet<string>) =>
  Object.entries(input).every(
    ([name, value]) => value === undefined || fields.has(name)
  );

/** Whether a repeat is added to a timed event written without a zone, which Google then needs. */
const needsZone = (input: Input, { start }: GoogleEvent) =>
  input.start === undefined &&
  input.end === undefined &&
  input.time_zone === undefined &&
  (input.recurrence ?? []).length > 0 &&
  start?.dateTime !== undefined &&
  start.timeZone === undefined;

/** The zones of the ends whose times the call does not give, which a patch merges in beside them. */
const zonesAlone = Effect.fnUntraced(function* zonesAlone(
  input: Input,
  current: GoogleEvent,
  isNamed: boolean
) {
  const isAlone = input.start === undefined && input.end === undefined;
  const added = needsZone(input, current);
  if (added && isNamed) {
    return yield* new BadTimes({
      reason:
        "an event that repeats needs a time zone, and this one has none: give time_zone",
    });
  }
  const zone = added
    ? yield* calendarZone(input.account, input.calendar_id ?? PRIMARY)
    : input.time_zone;
  // With one time given, time_zone is that time's, unless the end has a zone of its own.
  const ofStart =
    input.start === undefined && (isAlone || input.end_time_zone !== undefined)
      ? zone
      : undefined;
  const { end_time_zone = isAlone ? zone : undefined } = input;
  const ofEnd = input.end === undefined ? end_time_zone : undefined;
  if (current.start?.date !== undefined && [ofStart, ofEnd].some(isNamedZone)) {
    return yield* new BadTimes({
      reason: "a whole day has no time zone: give start and end as times too",
    });
  }
  return {
    end: ofEnd === undefined ? undefined : { timeZone: ofEnd },
    start: ofStart === undefined ? undefined : { timeZone: ofStart },
  };
});

/** A new Meet link only where there is none: another would change the link guests have. */
const addsMeet = (input: Input, current: GoogleEvent) =>
  input.meet === true &&
  current.hangoutLink === undefined &&
  (current.conferenceData?.entryPoints ?? []).length === 0;

/**
 * Sends the change after a last look at the event, and hands back what Google answers. Guests come
 * from that look, so an answer given since the first one is not sent back as it was.
 */
const patch = Effect.fnUntraced(function* patch(
  input: Input,
  current: GoogleEvent,
  sendUpdates: string,
  isNamed: boolean,
  guests: GuestChanges = {}
) {
  const calendarId = input.calendar_id ?? PRIMARY;
  // The event's own rules count, so a repeating event made timed gets a zone.
  const times = yield* timesOf(
    input.account,
    calendarId,
    // One that has a zone keeps it beside its new times.
    {
      ...input,
      recurrence:
        current.start?.timeZone === undefined
          ? (input.recurrence ?? current.recurrence)
          : [],
    },
    { isNamed, replacing: true }
  );
  const zones = yield* zonesAlone(input, current, isNamed);
  const meet = addsMeet(input, current);
  const now = yield* stillAs(input, current);
  const attendees = guestsThen(now, guests);
  if (attendees === null) {
    // Who is invited is in the version, so this is another event than the one judged.
    return yield* new ChangedMeanwhile({ event_id: input.id });
  }
  const changed = yield* sendFor(now, {
    account: input.account,
    body: given({
      ...extrasBody(input),
      attendees,
      conferenceData: meet ? meetRequest(randomUUID()) : undefined,
      description: input.description,
      end: times.end ?? zones.end,
      location: input.location,
      recurrence: input.recurrence,
      reminders: remindersOf(input.reminders),
      start: times.start ?? zones.start,
      summary: input.summary,
      transparency:
        input.busy === undefined ? undefined : transparencyOf(input.busy),
    }),
    method: "PATCH",
    ...eventsAt(calendarId, input.id),
    query: {
      ...extrasQuery(input),
      conferenceDataVersion: meet ? 1 : undefined,
      sendUpdates,
    },
  }).pipe(service.as(GoogleEvent));
  // Google replaces the whole list, so what it answers is held against who was to stay.
  const lost =
    attendees === undefined ? undefined : lostBy(now, attendees, changed);
  return { event: toEvent(calendarId, changed), lost };
});

const OPENNESS = { default: 1, private: 0, public: 2 } as const;

/** Leaves to update-any what others would see, be told of, or lose. */
const reachesNobody = Effect.fnUntraced(function* reachesNobody(
  input: Input,
  current: GoogleEvent
) {
  yield* isTheirOwnWhole(input, current, updateAnyEvent, changesTimes(input));
  yield* leftTo(
    updateAnyEvent,
    "public_event",
    input.visibility !== undefined &&
      OPENNESS[input.visibility] > OPENNESS[visibilityNow(current)]
  );
  if (
    input.visibility !== undefined &&
    OPENNESS[input.visibility] < OPENNESS[visibilityNow(current)]
  ) {
    // A more private event is hidden from those who read it now.
    yield* onlyTheirs(
      input.account,
      input.calendar_id ?? PRIMARY,
      updateAnyEvent,
      "hides_details"
    );
  }
  yield* leftTo(updateAnyEvent, "status", statusOf(current) !== null);
  // Who sees one date is who sees them all: Google changes the whole series.
  yield* leftTo(
    updateAnyEvent,
    "series",
    input.visibility !== undefined && current.recurringEventId !== undefined
  );
  yield* leftTo(
    updateAnyEvent,
    "declines",
    changesTimes(input) && declinesOf(current) !== "none"
  );
  yield* notPublic(input.account, input.calendar_id ?? PRIMARY, updateAnyEvent);
});

export const updateEventLive = implement(updateEvent, (asked) =>
  Effect.gen(function* update() {
    const log = yield* EvlogLogger;
    log.set({ event_id: asked.id });
    yield* takesAll(updateEvent, asked);
    const { input, isGiven } = withoutGuestFields(asked);
    // An empty list too: it could mean that nobody is to stay.
    yield* leftTo(updateAnyEvent, "guests", isGiven);
    const calendarId = input.calendar_id ?? PRIMARY;
    if (!changesOnly(input, OWN_VIEW)) {
      yield* notAnothersPrimary(input.account, calendarId, updateAnyEvent);
    }
    const current = yield* readToChange(input);
    if (!changesOnly(input, NOT_SEEN)) {
      yield* reachesNobody(input, current);
    }
    const { event: changed } = yield* patch(input, current, "none", false);
    const before = replaced(current, input, needsZone(input, current));
    return Object.keys(before).length === 0 ? changed : { ...changed, before };
  })
);

export const updateAnyEventLive = implement(updateAnyEvent, (input) =>
  Effect.gen(function* update() {
    yield* requirePersonApproval(updateAnyEvent);
    const log = yield* EvlogLogger;
    log.set({ event_id: input.id });
    const calendarId = input.calendar_id ?? PRIMARY;
    yield* isCalled(input.account, calendarId, input.calendar_name);
    const current = yield* readToChange(input);
    yield* isWholeAsRead(input, current, input);
    yield* areRightsAsRead(current, input);
    yield* areLinksAsRead(current, input);
    yield* isPublicAs(input.account, calendarId, input.public_calendar);
    yield* heldTo(
      "event",
      "declines",
      (changesTimes(input) && declinesOf(current) !== "none") ===
        (input.may_decline ?? false)
    );
    yield* heldTo(
      "event",
      "one_date",
      (input.visibility !== undefined &&
        current.recurringEventId !== undefined) ===
        (input.whole_series ?? false)
    );
    yield* heldTo("event", "other_guests", guestsThen(current, input) !== null);
    const { event, lost } = yield* patch(
      input,
      current,
      input.send_updates ?? SENT_TO,
      true,
      input
    );
    return lost === undefined ? event : { ...event, lost };
  })
);

export const describeUpdateAnyLive = implementDescription(
  describeUpdateAny,
  describeUpdateAny.line
);
