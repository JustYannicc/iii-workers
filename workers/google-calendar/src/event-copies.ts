// Copying an event, as Google Calendar's Duplicate does: into its calendar or another, with its
// guests only once the person approved it.
import { randomUUID } from "node:crypto";

import { given } from "connect/service";
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { heldTo, leftTo } from "./asks.ts";
import { BadTimes, SENT_TO } from "./common.ts";
import { duplicateEvent } from "./event-action-contracts.ts";
import {
  describeDuplicateAny,
  duplicateAnyEvent,
} from "./event-asks-contracts.ts";
import { duplicateLine } from "./event-lines.ts";
import {
  areRightsAsRead,
  isAsRead,
  read,
  withoutGuests,
  isVersion,
} from "./event-now.ts";
import type { Which } from "./event-now.ts";
import { eventsAt, GoogleEvent, PRIMARY, toEvent } from "./google.ts";
import { service } from "./service.ts";
import {
  isCalled,
  isPublicAs,
  notAnothersPrimary,
  notPublic,
  onlyTheirs,
} from "./sharing.ts";
import { describing, takesAll } from "./takes.ts";
import { meetRequest, timesOf } from "./times.ts";

interface Copy extends Which {
  readonly destination?: string | undefined;
  readonly end?: string;
  readonly start?: string;
  readonly time_zone?: string;
}

const timeOnly = (time: GoogleEvent["start"]) =>
  time === undefined
    ? undefined
    : given({
        date: time.date,
        dateTime: time.dateTime,
        timeZone: time.timeZone,
      });

const targetOf = ({ calendar_id, destination }: Copy) =>
  destination ?? calendar_id ?? PRIMARY;

/** The copy's own times, or none for the original's. */
const copyTimes = Effect.fnUntraced(function* copyTimes(
  input: Copy,
  original: GoogleEvent,
  isNamed: boolean
) {
  if ((input.start === undefined) !== (input.end === undefined)) {
    return yield* new BadTimes({
      reason: "give both start and end, or neither",
    });
  }
  if (input.time_zone !== undefined && input.start === undefined) {
    return yield* new BadTimes({
      reason: "time_zone goes with start and end; the original's zone stays",
    });
  }
  // A repeating copy at new moments needs a zone, as its original's rules do.
  return yield* timesOf(
    input.account,
    targetOf(input),
    { ...input, recurrence: original.recurrence },
    { isNamed }
  );
});

/** Makes the copy, inviting whoever is on the original. */
const copy = Effect.fnUntraced(function* copy(
  input: Copy,
  original: GoogleEvent,
  sendUpdates: string,
  isNamed: boolean
) {
  const log = yield* EvlogLogger;
  const target = targetOf(input);
  const times = yield* copyTimes(input, original, isNamed);
  const meet = original.hangoutLink !== undefined;
  const made = yield* service
    .send({
      account: input.account,
      body: given({
        attachments: original.attachments,
        attendees: original.attendees?.flatMap(({ email, optional, self }) =>
          self === true || email === undefined
            ? []
            : [given({ email, optional })]
        ),
        colorId: original.colorId,
        conferenceData: meet ? meetRequest(randomUUID()) : undefined,
        description: original.description,
        end: times.end ?? timeOnly(original.end),
        eventLabelId: original.eventLabelId,
        guestsCanInviteOthers: original.guestsCanInviteOthers,
        guestsCanModify: original.guestsCanModify,
        guestsCanSeeOtherGuests: original.guestsCanSeeOtherGuests,
        location: original.location,
        recurrence: original.recurrence,
        reminders: original.reminders,
        start: times.start ?? timeOnly(original.start),
        summary: original.summary,
        transparency: original.transparency,
        visibility: original.visibility,
      }),
      method: "POST",
      ...eventsAt(target),
      query: {
        conferenceDataVersion: meet ? 1 : undefined,
        eventLabelVersion: original.eventLabelId === undefined ? undefined : 1,
        sendUpdates,
        supportsAttachments:
          original.attachments === undefined ? undefined : true,
      },
    })
    .pipe(service.as(GoogleEvent));
  log.set({ duplicated: { event_id: made.id, from: input.id } });
  return toEvent(target, made);
});

export const duplicateEventLive = implement(duplicateEvent, (input) =>
  Effect.gen(function* copying() {
    yield* takesAll(duplicateEvent, input);
    const { account, calendar_id = PRIMARY, destination } = input;
    const original = yield* read(input);
    yield* withoutGuests(original, duplicateAnyEvent);
    yield* leftTo(
      duplicateAnyEvent,
      "public_event",
      original.visibility === "public"
    );
    yield* notAnothersPrimary(account, targetOf(input), duplicateAnyEvent);
    yield* destination === undefined || destination === calendar_id
      ? notPublic(account, calendar_id, duplicateAnyEvent)
      : onlyTheirs(account, destination, duplicateAnyEvent);
    return yield* copy(input, original, "none", false);
  })
);

export const duplicateAnyEventLive = implement(duplicateAnyEvent, (input) =>
  Effect.gen(function* copying() {
    yield* requirePersonApproval(duplicateAnyEvent);
    yield* takesAll(duplicateAnyEvent, input);
    const { account, destination, destination_name } = input;
    yield* isCalled(account, input.calendar_id, input.calendar_name);
    if (destination_name !== undefined) {
      yield* isCalled(account, destination, destination_name);
    }
    const original = yield* read(input);
    yield* isVersion(original, input.version);
    yield* isAsRead(original, input);
    yield* areRightsAsRead(original, input);
    yield* heldTo(
      "event",
      "public_details",
      (original.visibility === "public") === input.public_details
    );
    yield* isPublicAs(account, targetOf(input), input.public_destination);
    return yield* copy(input, original, input.send_updates ?? SENT_TO, true);
  })
);

export const describeDuplicateAnyLive = describing(
  describeDuplicateAny,
  duplicateLine
);
