// Changing an event: only the fields given change. Google merges a patch's objects into what is
// there and replaces its lists, so every change looks at the event first, which also says whether
// anybody else is on it.
import { randomUUID } from "node:crypto";

import { given } from "connect/service";
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { heldTo, leftTo } from "./asks.ts";
import { SENT_TO } from "./common.ts";
import { describeUpdateAny, updateAnyEvent } from "./event-asks-contracts.ts";
import { replaced, visibilityNow } from "./event-before.ts";
import { updateLine } from "./event-change-lines.ts";
import { updateEvent } from "./event-contracts.ts";
import { extrasBody, extrasQuery } from "./event-extras.ts";
import { isTheirOwnWhole, isWholeAsRead, readThere } from "./event-now.ts";
import { remindersOf } from "./events.ts";
import {
  declinesOf,
  eventsAt,
  GoogleEvent,
  PRIMARY,
  toEvent,
} from "./google.ts";
import { service } from "./service.ts";
import { isCalled, isPublicAs, notPublic } from "./sharing.ts";
import { calendarZone, meetRequest, timesOf } from "./times.ts";
import { lineFor } from "./words.ts";

type Input = Omit<
  typeof updateEvent.input.Type,
  "attendees" | "optional_attendees"
>;

const transparencyOf = (busy: boolean) => (busy ? "opaque" : "transparent");

const movesIt = (input: Input) =>
  input.start !== undefined ||
  input.end !== undefined ||
  input.time_zone !== undefined;

/** Whether the change moves the event or its dates. */
const changesTimes = (input: Input) =>
  movesIt(input) || input.recurrence !== undefined;

/** Whether the change is one others cannot see: the account's reminders, the event's look. */
const isPrivateChange = ({
  account: _account,
  calendar_id: _calendar,
  color_id: _color,
  id: _id,
  label_id: _label,
  reminders: _reminders,
  ...seen
}: Input) => Object.values(seen).every((value) => value === undefined);

/**
 * A zone alone, or a repeat added to a timed event written without one (Google needs it): the zone
 * on both ends, which a patch merges in beside their times.
 */
const zoneOnly = (input: Input, calendarId: string, current: GoogleEvent) =>
  Effect.gen(function* zone() {
    if (input.start !== undefined || input.end !== undefined) {
      return;
    }
    if (input.time_zone !== undefined) {
      return { timeZone: input.time_zone };
    }
    const needs =
      (input.recurrence ?? []).length > 0 &&
      current.start?.dateTime !== undefined &&
      current.start.timeZone === undefined;
    return needs
      ? { timeZone: yield* calendarZone(input.account, calendarId) }
      : undefined;
  });

/** A new Meet link only where there is none: another would change the link guests have. */
const addsMeet = (input: Input, current: GoogleEvent) =>
  input.meet === true &&
  current.hangoutLink === undefined &&
  (current.conferenceData?.entryPoints ?? []).length === 0;

type Guests = NonNullable<GoogleEvent["attendees"]>;

/** Sends the change, `attendees` in place of the event's when given. */
const patch = Effect.fnUntraced(function* patch(
  input: Input,
  current: GoogleEvent,
  sendUpdates: string,
  attendees?: Guests
) {
  const calendarId = input.calendar_id ?? PRIMARY;
  // The event's own rules count, so a repeating event made timed gets a zone.
  const times = yield* timesOf(
    input.account,
    calendarId,
    { ...input, recurrence: input.recurrence ?? current.recurrence },
    { replacing: true }
  );
  const zone = yield* zoneOnly(input, calendarId, current);
  const meet = addsMeet(input, current);
  const event = yield* service
    .send({
      account: input.account,
      body: given({
        ...extrasBody(input),
        attendees,
        conferenceData: meet ? meetRequest(randomUUID()) : undefined,
        description: input.description,
        end: times.end ?? zone,
        location: input.location,
        recurrence: input.recurrence,
        reminders: remindersOf(input.reminders),
        start: times.start ?? zone,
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
    })
    .pipe(service.as(GoogleEvent));
  return toEvent(calendarId, event);
});

const OPENNESS = { default: 1, private: 0, public: 2 } as const;

/** Events that tell others about the person, each made only once they approved it. */
const TELLS_OTHERS = new Set(["outOfOffice", "workingLocation"]);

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
  yield* leftTo(
    updateAnyEvent,
    "status",
    TELLS_OTHERS.has(current.eventType ?? "default")
  );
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

export const updateEventLive = implement(
  updateEvent,
  ({ attendees, optional_attendees, ...input }) =>
    Effect.gen(function* update() {
      const log = yield* EvlogLogger;
      log.set({ event_id: input.id });
      yield* leftTo(
        updateAnyEvent,
        "guests",
        attendees !== undefined || optional_attendees !== undefined
      );
      const current = yield* readThere(input);
      if (!isPrivateChange(input)) {
        yield* reachesNobody(input, current);
      }
      const changed = yield* patch(input, current, "none");
      const before = replaced(current, input);
      return Object.keys(before).length === 0
        ? changed
        : { ...changed, before };
    })
);

interface GuestChanges {
  readonly add_guests?: readonly string[];
  readonly add_optional_guests?: readonly string[];
  readonly make_optional?: readonly string[];
  readonly make_required?: readonly string[];
  readonly remove_guests?: readonly string[];
}

const lowercased = (emails: readonly string[] | undefined) =>
  new Set((emails ?? []).map((email) => email.toLowerCase()));

/**
 * The guests from then on, those kept with their answers; undefined when the call changes none, and
 * null when it adds one who is there or changes one who is not, or Google hides some: sending the
 * list back would take those off.
 */
const guestsThen = (current: GoogleEvent, changes: GuestChanges) => {
  const added = [
    ...(changes.add_guests ?? []).map((email) => ({ email })),
    ...(changes.add_optional_guests ?? []).map((email) => ({
      email,
      optional: true,
    })),
  ];
  const optional = lowercased(changes.make_optional);
  const required = lowercased(changes.make_required);
  const removed = lowercased(changes.remove_guests);
  const touched = [...optional, ...required, ...removed];
  if (added.length + touched.length === 0) {
    return;
  }
  const now = current.attendees ?? [];
  const there = lowercased(now.flatMap(({ email }) => email ?? []));
  const isSo =
    current.attendeesOmitted !== true &&
    touched.every((email) => there.has(email)) &&
    !added.some(({ email }) => there.has(email.toLowerCase()));
  if (!isSo) {
    return null;
  }
  const kept = now.flatMap((guest) => {
    const email = guest.email?.toLowerCase() ?? "";
    if (removed.has(email)) {
      return [];
    }
    const changes_it = optional.has(email) || required.has(email);
    return [changes_it ? { ...guest, optional: optional.has(email) } : guest];
  });
  return [...kept, ...added];
};

export const updateAnyEventLive = implement(updateAnyEvent, (input) =>
  Effect.gen(function* update() {
    yield* requirePersonApproval(updateAnyEvent);
    const log = yield* EvlogLogger;
    log.set({ event_id: input.id });
    const calendarId = input.calendar_id ?? PRIMARY;
    yield* isCalled(input.account, calendarId, input.calendar_name);
    const current = yield* readThere(input);
    yield* isWholeAsRead(input, current, input);
    yield* isPublicAs(input.account, calendarId, input.public_calendar);
    yield* heldTo(
      "event",
      "declines",
      (changesTimes(input) && declinesOf(current) !== "none") ===
        (input.may_decline ?? false)
    );
    const attendees = guestsThen(current, input);
    yield* heldTo("event", "other_guests", attendees !== null);
    return yield* patch(
      input,
      current,
      input.send_updates ?? SENT_TO,
      attendees ?? undefined
    );
  })
);

export const describeUpdateAnyLive = implementDescription(
  describeUpdateAny,
  (input: typeof updateAnyEvent.input.Type) => lineFor(updateLine(input))
);
