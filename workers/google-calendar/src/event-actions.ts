// What is done to an event as a whole: deleted, moved, answered, or made from a sentence.
import { given } from "connect/service";
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { leftTo } from "./asks.ts";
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
  readThere,
} from "./event-now.ts";
import type { Which } from "./event-now.ts";
import {
  eventsAt,
  GoogleEvent,
  PRIMARY,
  selfOf,
  toEvent,
  under,
} from "./google.ts";
import { service } from "./service.ts";
import { isCalled, isPublicAs, notToOthers } from "./sharing.ts";
import { lineFor } from "./words.ts";

const noted = (event_id: string) =>
  Effect.gen(function* note() {
    (yield* EvlogLogger).set({ event_id });
  });

/** An event Google makes from a mail, or from a contact's or the account's own birthday. */
const isGooglesOwn = ({ birthdayProperties, eventType }: GoogleEvent) =>
  eventType === "fromGmail" ||
  (eventType === "birthday" &&
    (birthdayProperties?.contact !== undefined ||
      (birthdayProperties?.type ?? "birthday") !== "birthday"));

const remove = ({ account, calendar_id, id }: Which, sendUpdates: string) =>
  // Google answers 204 with nothing in it.
  service
    .send({
      account,
      method: "DELETE",
      ...eventsAt(calendar_id ?? PRIMARY, id),
      query: { sendUpdates },
    })
    .pipe(Effect.as({ deleted: id }));

export const deleteEventLive = implement(deleteEvent, (input) =>
  Effect.gen(function* deleting() {
    yield* noted(input.id);
    const event = yield* readThere(input);
    yield* leftTo(deleteAnyEvent, "not_made_again", isGooglesOwn(event));
    yield* isTheirOwnWhole(input, event, deleteAnyEvent, true);
    return yield* remove(input, "none");
  })
);

export const deleteAnyEventLive = implement(deleteAnyEvent, (input) =>
  Effect.gen(function* deleting() {
    yield* requirePersonApproval(deleteAnyEvent);
    yield* noted(input.id);
    yield* isCalled(input.account, input.calendar_id, input.calendar_name);
    yield* isWholeAsRead(input, yield* readThere(input), input);
    return yield* remove(input, input.send_updates ?? SENT_TO);
  })
);

const moveTo = (
  { account, calendar_id, id }: Which,
  destination: string,
  sendUpdates: string
) =>
  service
    .send({
      account,
      method: "POST",
      ...under(eventsAt(calendar_id ?? PRIMARY, id), "move"),
      query: { destination, sendUpdates },
    })
    .pipe(
      service.as(GoogleEvent),
      Effect.map((event) => toEvent(destination, event))
    );

export const moveEventLive = implement(moveEvent, (input) =>
  Effect.gen(function* moving() {
    yield* noted(input.id);
    const event = yield* readThere(input);
    yield* isTheirOwnWhole(input, event, moveAnyEvent, true);
    yield* notToOthers(input.account, input.destination, moveAnyEvent);
    return yield* moveTo(input, input.destination, "none");
  })
);

export const moveAnyEventLive = implement(moveAnyEvent, (input) =>
  Effect.gen(function* moving() {
    yield* requirePersonApproval(moveAnyEvent);
    yield* noted(input.id);
    const { account, destination } = input;
    yield* isCalled(account, input.calendar_id, input.calendar_name);
    yield* isCalled(account, destination, input.destination_name);
    yield* isWholeAsRead(input, yield* readThere(input), input);
    yield* isPublicAs(account, destination, input.public_destination);
    return yield* moveTo(input, destination, input.send_updates ?? SENT_TO);
  })
);

export const respondLive = implement(respond, (input) =>
  Effect.gen(function* answer() {
    yield* requirePersonApproval(respond);
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    log.set({ responded: { event_id: input.id, response: input.response } });
    yield* isCalled(input.account, calendarId, input.calendar_name);
    const event = yield* readThere(input);
    const me = selfOf(event);
    if (me === undefined) {
      return yield* new NotInvited({ event_id: input.id });
    }
    yield* isAsRead(event, input);
    // Only the account's own entry, with attendeesOmitted: Google then changes that guest's answer
    // and keeps every other guest as they are
    // (https://developers.google.com/workspace/calendar/api/v3/reference/events#attendeesOmitted).
    const updated = yield* service
      .send({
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
        query: { sendUpdates: input.send_updates },
      })
      .pipe(service.as(GoogleEvent));
    return toEvent(calendarId, updated);
  })
);

export const quickAddLive = implement(quickAdd, (input) =>
  Effect.gen(function* add() {
    yield* requirePersonApproval(quickAdd);
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    yield* isCalled(input.account, calendarId, input.calendar_name);
    yield* isPublicAs(input.account, calendarId, input.public_calendar);
    const event = yield* service
      .send({
        account: input.account,
        method: "POST",
        ...under(eventsAt(calendarId), "quickAdd"),
        query: { sendUpdates: input.send_updates, text: input.text },
      })
      .pipe(service.as(GoogleEvent));
    log.set({ created: { event_id: event.id, quick: true } });
    return toEvent(calendarId, event);
  })
);

export const describeDeleteAnyLive = implementDescription(
  describeDeleteAny,
  (input: typeof deleteAnyEvent.input.Type) => lineFor(deleteLine(input))
);
export const describeMoveAnyLive = implementDescription(
  describeMoveAny,
  (input: typeof moveAnyEvent.input.Type) => lineFor(moveLine(input))
);
export const describeRespondLive = implementDescription(
  describeRespond,
  (input: typeof respond.input.Type) => lineFor(respondLine(input))
);
export const describeQuickAddLive = implementDescription(
  describeQuickAdd,
  (input: typeof quickAdd.input.Type) => lineFor(quickAddLine(input))
);
