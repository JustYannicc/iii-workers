// What is done to an event as a whole: deleted, moved, answered, or made from a sentence.
import { given } from "connect/service";
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { heldTo, leftTo } from "./asks.ts";
import { NotInvited, SENT_TO } from "./common.ts";
import { deleteEvent, moveEvent } from "./event-action-contracts.ts";
import {
  deleteAnyEvent,
  describeDeleteAny,
  describeMoveAny,
  describeQuickAdd,
  describeRespond,
  moveAnyEvent,
  quickAdd,
  respond,
} from "./event-asks-contracts.ts";
import {
  deleteLine,
  moveLine,
  quickAddLine,
  respondLine,
} from "./event-lines.ts";
import {
  isAsRead,
  isTheirOwnWhole,
  isWholeAsRead,
  readToChange,
  sendFor,
  stillAs,
} from "./event-now.ts";
import type { Which } from "./event-now.ts";
import {
  eventsAt,
  GoogleEvent,
  PRIMARY,
  selfOf,
  statusOf,
  toEvent,
  under,
} from "./google.ts";
import { service } from "./service.ts";
import {
  isCalled,
  isPublicAs,
  notAnothersPrimary,
  onlyTheirs,
} from "./sharing.ts";
import { describing, takesAll } from "./takes.ts";

const noted = (event_id: string) =>
  Effect.gen(function* note() {
    (yield* EvlogLogger).set({ event_id });
  });

/**
 * An event Google makes from a mail, or from a contact's or the account's own birthday. A birthday
 * that does not say which it is may be one; one without a type is a plain birthday, as Google says
 * (https://developers.google.com/workspace/calendar/api/v3/reference/events#birthdayProperties.type).
 */
const isGooglesOwn = ({ birthdayProperties, eventType }: GoogleEvent) =>
  eventType === "fromGmail" ||
  (eventType === "birthday" &&
    (birthdayProperties === undefined ||
      birthdayProperties.contact !== undefined ||
      (birthdayProperties.type ?? "birthday") !== "birthday"));

const remove = (which: Which, seen: GoogleEvent, sendUpdates: string) =>
  stillAs(which, seen).pipe(
    Effect.flatMap((now) =>
      sendFor(now, {
        account: which.account,
        method: "DELETE",
        ...eventsAt(which.calendar_id ?? PRIMARY, which.id),
        query: { sendUpdates },
      })
    ),
    // Google answers 204 with nothing in it.
    Effect.as({ deleted: which.id })
  );

export const deleteEventLive = implement(deleteEvent, (input) =>
  Effect.gen(function* deleting() {
    yield* takesAll(deleteEvent, input);
    yield* noted(input.id);
    const { account, calendar_id = PRIMARY } = input;
    yield* notAnothersPrimary(account, calendar_id, deleteAnyEvent);
    const event = yield* readToChange(input);
    yield* leftTo(deleteAnyEvent, "not_made_again", isGooglesOwn(event));
    yield* leftTo(deleteAnyEvent, "status", statusOf(event) !== null);
    yield* isTheirOwnWhole(input, event, deleteAnyEvent, true);
    return yield* remove(input, event, "none");
  })
);

export const deleteAnyEventLive = implement(deleteAnyEvent, (input) =>
  Effect.gen(function* deleting() {
    yield* requirePersonApproval(deleteAnyEvent);
    yield* takesAll(deleteAnyEvent, input);
    yield* noted(input.id);
    yield* isCalled(input.account, input.calendar_id, input.calendar_name);
    const event = yield* readToChange(input);
    yield* isWholeAsRead(input, event, input);
    yield* heldTo(
      "event",
      "status_or_not",
      statusOf(event) === input.status_now
    );
    return yield* remove(input, event, input.send_updates ?? SENT_TO);
  })
);

/** Moves the event after a last look at it; Google documents no guard of its own for a move. */
const moveTo = (
  which: Which,
  seen: GoogleEvent,
  destination: string,
  sendUpdates: string
) =>
  stillAs(which, seen).pipe(
    Effect.andThen(
      service.send({
        account: which.account,
        method: "POST",
        ...under(eventsAt(which.calendar_id ?? PRIMARY, which.id), "move"),
        query: { destination, sendUpdates },
      })
    ),
    service.as(GoogleEvent),
    Effect.map((event) => toEvent(destination, event))
  );

export const moveEventLive = implement(moveEvent, (input) =>
  Effect.gen(function* moving() {
    yield* takesAll(moveEvent, input);
    yield* noted(input.id);
    const { account, calendar_id = PRIMARY, destination } = input;
    const event = yield* readToChange(input);
    yield* isTheirOwnWhole(input, event, moveAnyEvent, true);
    // Those who see it now would lose it, and moving it back shows it to them again, which asks.
    for (const each of [calendar_id, destination]) {
      yield* notAnothersPrimary(account, each, moveAnyEvent);
      yield* onlyTheirs(account, each, moveAnyEvent);
    }
    const moved = yield* moveTo(input, event, destination, "none");
    const { label_id } = toEvent(calendar_id, event);
    return label_id === null ? moved : { ...moved, before: { label_id } };
  })
);

export const moveAnyEventLive = implement(moveAnyEvent, (input) =>
  Effect.gen(function* moving() {
    yield* requirePersonApproval(moveAnyEvent);
    yield* takesAll(moveAnyEvent, input);
    yield* noted(input.id);
    const { account, destination } = input;
    yield* isCalled(account, input.calendar_id, input.calendar_name);
    yield* isCalled(account, destination, input.destination_name);
    const event = yield* readToChange(input);
    yield* isWholeAsRead(input, event, input);
    yield* heldTo(
      "event",
      "label_or_not",
      (toEvent(destination, event).label_id !== null) === input.has_label_now
    );
    yield* isPublicAs(account, destination, input.public_destination);
    return yield* moveTo(
      input,
      event,
      destination,
      input.send_updates ?? SENT_TO
    );
  })
);

export const respondLive = implement(respond, (input) =>
  Effect.gen(function* answer() {
    yield* requirePersonApproval(respond);
    yield* takesAll(respond, input);
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    log.set({ responded: { event_id: input.id, response: input.response } });
    yield* isCalled(input.account, calendarId, input.calendar_name);
    const event = yield* readToChange(input);
    if (selfOf(event) === undefined) {
      return yield* new NotInvited({ event_id: input.id });
    }
    yield* isAsRead(event, input);
    const now = yield* stillAs(input, event);
    // Who is invited is the same by then; what the account said itself is what it says now.
    const me = selfOf(now) ?? {};
    // Only the account's own entry, with attendeesOmitted: Google then changes that guest's answer
    // and keeps every other guest as they are
    // (https://developers.google.com/workspace/calendar/api/v3/reference/events#attendeesOmitted).
    const updated = yield* sendFor(now, {
      account: input.account,
      body: {
        attendees: [
          given({
            additionalGuests: me.additionalGuests,
            comment: input.comment ?? me.comment,
            displayName: me.displayName,
            email: me.email,
            optional: me.optional,
            responseStatus: input.response,
          }),
        ],
        attendeesOmitted: true,
      },
      method: "PATCH",
      ...eventsAt(calendarId, input.id),
      query: { sendUpdates: input.send_updates ?? SENT_TO },
    }).pipe(service.as(GoogleEvent));
    return toEvent(calendarId, updated);
  })
);

export const quickAddLive = implement(quickAdd, (input) =>
  Effect.gen(function* add() {
    yield* requirePersonApproval(quickAdd);
    yield* takesAll(quickAdd, input);
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    yield* isCalled(input.account, calendarId, input.calendar_name);
    yield* isPublicAs(input.account, calendarId, input.public_calendar);
    const event = yield* service
      .send({
        account: input.account,
        method: "POST",
        ...under(eventsAt(calendarId), "quickAdd"),
        query: {
          sendUpdates: input.send_updates ?? SENT_TO,
          text: input.text,
        },
      })
      .pipe(service.as(GoogleEvent));
    log.set({ created: { event_id: event.id, quick: true } });
    return toEvent(calendarId, event);
  })
);

export const describeDeleteAnyLive = describing(describeDeleteAny, deleteLine);
export const describeMoveAnyLive = describing(describeMoveAny, moveLine);
export const describeRespondLive = describing(describeRespond, respondLine);
export const describeQuickAddLive = describing(describeQuickAdd, quickAddLine);
