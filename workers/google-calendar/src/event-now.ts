// An event as it is just before a write: whether anybody else is on it, and whether it is the one
// the person read about.
import type { ServiceCall } from "connect/service";
import { Effect, Schema } from "effect";

import { AsksFirst, heldTo, leftTo } from "./asks.ts";
import {
  CannotTellVersion,
  ChangedMeanwhile,
  EventCancelled,
} from "./common.ts";
import { LinksNow } from "./event-links.ts";
import type { RightsNow } from "./event-parts.ts";
import {
  EventList,
  eventsAt,
  GoogleEvent,
  PRIMARY,
  rightsOf,
  linksNow,
} from "./google.ts";
import { service } from "./service.ts";

/** Which event a call is about. */
export interface Which {
  readonly account?: string | undefined;
  readonly calendar_id?: string | undefined;
  readonly id: string;
}

export const read = ({ account, calendar_id, id }: Which) =>
  service
    .send({ account, method: "GET", ...eventsAt(calendar_id ?? PRIMARY, id) })
    .pipe(service.as(GoogleEvent));

/** The event, unless it was deleted: Google still answers one of those, and takes changes to it. */
export const readThere = (which: Which) =>
  read(which).pipe(
    Effect.tap(({ status }) =>
      status === "cancelled"
        ? Effect.fail(new EventCancelled({ event_id: which.id }))
        : Effect.void
    )
  );

/** Fails with ChangedMeanwhile unless the event is the version `said`, when that is given. */
export const isVersion = (
  { fingerprint, id }: GoogleEvent,
  said: string | undefined
) =>
  said === undefined || said === fingerprint
    ? Effect.void
    : Effect.fail(new ChangedMeanwhile({ event_id: id }));

/** The event to change, which is there and the version the call names, when it names one. */
export const readToChange = (which: Which & { readonly version?: string }) =>
  readThere(which).pipe(Effect.tap((event) => isVersion(event, which.version)));

/**
 * The event at a last look, right before a change of it: as it was `seen`, but for what moves by
 * itself, such as a guest's answer given since.
 */
export const stillAs = (which: Which, seen: GoogleEvent) =>
  readThere(which).pipe(
    Effect.tap((event) => isVersion(event, seen.fingerprint))
  );

/** What Google answers a change meant for another version of the event than it has. */
const OTHER_VERSION = 412;

/**
 * Sends a change of the event as it is at that last look, which `If-Match` names by Google's own
 * version, so that not even an answer given after it is written over. Google holds a deletion to
 * that; it documents it for a full update too, but not for a patch.
 */
export const sendFor = Effect.fnUntraced(function* sendFor(
  { etag, id }: GoogleEvent,
  request: Omit<ServiceCall, "headers">
) {
  if (etag === undefined) {
    return yield* new CannotTellVersion({ event_id: id });
  }
  return yield* service
    .send({ ...request, headers: { "if-match": etag } })
    .pipe(
      Effect.mapError((failure) =>
        failure._tag === "ServiceRefused" && failure.status === OTHER_VERSION
          ? new ChangedMeanwhile({ event_id: id })
          : failure
      )
    );
});

export const isRepeating = ({ recurrence }: GoogleEvent) =>
  (recurrence ?? []).length > 0;

// Google's largest page of events is 2500; a series with more dates changed than this is not one
// whose every date is worth reading before a change.
const MOST_DATES = 250;

/**
 * The dates of a repeating event that were changed or cancelled one by one, each an event of its
 * own that can have guests of its own; null when they cannot all be told. None for an event that
 * does not repeat.
 */
const changedDates = Effect.fnUntraced(function* changedDates(
  { account, calendar_id }: Which,
  event: GoogleEvent
) {
  if (!isRepeating(event)) {
    return [];
  }
  if (event.iCalUID === undefined) {
    return null;
  }
  const { items, nextPageToken } = yield* service
    .send({
      account,
      method: "GET",
      ...eventsAt(calendar_id ?? PRIMARY),
      query: {
        iCalUID: event.iCalUID,
        maxResults: MOST_DATES,
        showDeleted: true,
      },
    })
    .pipe(service.as(EventList));
  // Google does not document leaving items out, so an answer without them says nothing.
  return nextPageToken === undefined && items !== undefined
    ? items.filter((each) => each.recurringEventId === event.id)
    : null;
});

/**
 * Whoever is on the event beside the calendar. An event nobody was invited to comes without the
 * list; that Google left some of a list out, it says with attendeesOmitted
 * (https://developers.google.com/workspace/calendar/api/v3/reference/events#attendeesOmitted).
 */
const others = ({ attendees }: GoogleEvent) =>
  (attendees ?? []).filter((each) => each.self !== true);

/** How many different people and rooms are on these events beside the calendar's own person. */
const guestsOn = (events: readonly GoogleEvent[] | null) => {
  if (
    events === null ||
    events.some((each) => each.attendeesOmitted === true)
  ) {
    return null;
  }
  const guests = events.flatMap(others);
  const named = guests.flatMap(({ email }) =>
    email === undefined ? [] : [email.toLowerCase()]
  );
  return new Set(named).size + guests.length - named.length;
};

const withDates = (event: GoogleEvent, dates: readonly GoogleEvent[] | null) =>
  dates === null ? null : [event, ...dates];

/**
 * Leaves the write to `asking` when anybody beside the calendar is on one of these, or another one
 * organizes the event. Whose the calendar is, sharing.ts says: `self` means only that calendar.
 */
const nobodyElse = (
  events: readonly GoogleEvent[] | null,
  event: GoogleEvent,
  asking: { readonly id: string }
) => {
  const guests_now = guestsOn(events);
  // An event that does not say whose it is may be somebody else's.
  return guests_now === 0 && event.organizer?.self === true
    ? Effect.void
    : Effect.fail(
        new AsksFirst({ function_id: asking.id, guests_now, reason: "guests" })
      );
};

/** Leaves the write to `asking` when this one event has guests, whoever it belongs to. */
export const withoutGuests = (
  event: GoogleEvent,
  asking: { readonly id: string }
) => {
  const guests_now = guestsOn([event]);
  return guests_now === 0
    ? Effect.void
    : Effect.fail(
        new AsksFirst({ function_id: asking.id, guests_now, reason: "guests" })
      );
};

/** The same for this event alone, its single dates left out. */
const isTheirOwn = (event: GoogleEvent, asking: { readonly id: string }) =>
  nobodyElse([event], event, asking);

/**
 * Leaves the write to `asking` unless neither the event nor any date of it has guests, and, when
 * `losesDates`, unless no date of it was changed one by one: Google does not say what becomes of
 * those when the whole event moves, is restored or gets other times.
 */
export const isTheirOwnWhole = Effect.fnUntraced(function* isTheirOwnWhole(
  which: Which,
  event: GoogleEvent,
  asking: { readonly id: string },
  losesDates: boolean
) {
  yield* isTheirOwn(event, asking);
  const dates = yield* changedDates(which, event);
  yield* nobodyElse(withDates(event, dates), event, asking);
  yield* leftTo(asking, "series", losesDates && (dates ?? []).length > 0);
});

/** What the person read of an event. */
interface Read {
  readonly guests_now: number | null;
  readonly organizer_now: string | null;
  readonly repeats_now: boolean;
  readonly start_now: string;
  readonly summary_now: string | null;
}

const startsThen = ({ start }: GoogleEvent, said: string) =>
  start?.date === said ||
  (start?.dateTime !== undefined &&
    said.includes("T") &&
    Date.parse(start.dateTime) === Date.parse(said));

const organizerOf = ({ organizer }: GoogleEvent) =>
  organizer?.self === true ? null : (organizer?.email ?? "unknown");

/** Fails with NotWhatWasApproved unless the event is as the person read, single dates left out. */
export const isAsRead = Effect.fnUntraced(function* isAsRead(
  event: GoogleEvent,
  said: Read,
  events: readonly GoogleEvent[] | null = [event]
) {
  yield* heldTo(
    "event",
    "other_name",
    (event.summary ?? null) === said.summary_now
  );
  yield* heldTo("event", "other_time", startsThen(event, said.start_now));
  yield* heldTo(
    "event",
    "other_organizer",
    organizerOf(event) === said.organizer_now
  );
  yield* heldTo(
    "event",
    "repeats_or_not",
    isRepeating(event) === said.repeats_now
  );
  yield* heldTo("event", "other_guests", guestsOn(events) === said.guests_now);
});

/** Fails with NotWhatWasApproved unless its guests may do what the call says of them, when it does. */
export const areRightsAsRead = (event: GoogleEvent, said: RightsNow) => {
  const now = rightsOf(event);
  const {
    guests_can_invite_others_now = now.guests_can_invite_others,
    guests_can_modify_now = now.guests_can_modify,
  } = said;
  return heldTo(
    "event",
    "guest_rights",
    guests_can_invite_others_now === now.guests_can_invite_others &&
      guests_can_modify_now === now.guests_can_modify
  );
};

const areSameLinks = Schema.toEquivalence(LinksNow);
/** Fails with NotWhatWasApproved unless its links lead where the call says, when it does. */
export const areLinksAsRead = (
  event: GoogleEvent,
  { links_now }: { readonly links_now?: typeof LinksNow.Type }
) =>
  heldTo(
    "event",
    "links",
    links_now === undefined || areSameLinks(links_now, linksNow(event))
  );

/** The same, the guests of its single dates counted too. */
export const isWholeAsRead = Effect.fnUntraced(function* isWholeAsRead(
  which: Which,
  event: GoogleEvent,
  said: Read
) {
  const dates = yield* changedDates(which, event);
  yield* isAsRead(event, said, withDates(event, dates));
});
