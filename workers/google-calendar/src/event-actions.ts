// What is done to an event as a whole: answer its invitation, delete it, move it, or make one from
// a sentence.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import { EventCancelled, NotInvited } from "./common.ts";
import {
  deleteEvent,
  moveEvent,
  quickAdd,
  respond,
} from "./event-action-contracts.ts";
import { PRIMARY, read } from "./events.ts";
import { eventsPath, GoogleEvent, selfOf, shaped } from "./google.ts";
import { service } from "./service.ts";

export const respondLive = implement(respond, (input) =>
  Effect.gen(function* answer() {
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    log.set({ responded: { event_id: input.id, response: input.response } });
    const event = yield* read(input.account, calendarId, input.id);
    if (event.status === "cancelled") {
      return yield* new EventCancelled({ event_id: input.id });
    }
    const me = selfOf(event);
    if (me === undefined) {
      return yield* new NotInvited({ event_id: input.id });
    }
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
        path: eventsPath(calendarId, input.id),
        query: { sendUpdates: input.send_updates },
      })
      .pipe(service.as(GoogleEvent));
    return shaped(calendarId, updated);
  })
);

export const deleteEventLive = implement(deleteEvent, (input) =>
  Effect.gen(function* remove() {
    const log = yield* EvlogLogger;
    log.set({ event_id: input.id });
    // Google answers 204 with nothing in it.
    yield* service.send({
      account: input.account,
      method: "DELETE",
      path: eventsPath(input.calendar_id ?? PRIMARY, input.id),
      query: { sendUpdates: input.send_updates },
    });
    return { deleted: input.id };
  })
);

export const moveEventLive = implement(moveEvent, (input) =>
  Effect.gen(function* move() {
    const log = yield* EvlogLogger;
    log.set({ event_id: input.id });
    const event = yield* service
      .send({
        account: input.account,
        method: "POST",
        path: `${eventsPath(input.calendar_id ?? PRIMARY, input.id)}/move`,
        query: {
          destination: input.destination,
          sendUpdates: input.send_updates,
        },
      })
      .pipe(service.as(GoogleEvent));
    return shaped(input.destination, event);
  })
);

export const quickAddLive = implement(quickAdd, (input) =>
  Effect.gen(function* add() {
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    const event = yield* service
      .send({
        account: input.account,
        method: "POST",
        path: `${eventsPath(calendarId)}/quickAdd`,
        query: { sendUpdates: input.send_updates, text: input.text },
      })
      .pipe(service.as(GoogleEvent));
    log.set({ created: { event_id: event.id, quick: true } });
    return shaped(calendarId, event);
  })
);
