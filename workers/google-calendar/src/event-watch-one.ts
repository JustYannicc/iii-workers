/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The watch of one calendar event: how it is read, and what about it is news.
import { Clock, Effect, Schema } from "effect";
import { quotaPerAccount, watching } from "iii-effect-adapters/watch";
import type { Seen } from "iii-effect-adapters/watch";
import { ownerOf } from "removed-accounts";

import { eventWatchOne } from "./event-watch-one-contracts.ts";
import type { EventState, WatchedEvent } from "./event-watch-one-contracts.ts";
import { eventsAt, PRIMARY } from "./google.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

const GONE = new Set([404, 410]);
const DAY_MS = 24 * 60 * 60 * 1000;

const When = Schema.Struct({
  date: Schema.optionalKey(Schema.String),
  dateTime: Schema.optionalKey(Schema.String),
});

/** An event as far as a watch needs it: no title, place, description or address. */
const WatchEvent = Schema.Struct({
  attendees: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        responseStatus: Schema.optionalKey(Schema.String),
        self: Schema.optionalKey(Schema.Boolean),
      })
    )
  ),
  end: Schema.optionalKey(When),
  recurrence: Schema.optionalKey(Schema.Array(Schema.String)),
  start: Schema.optionalKey(When),
  status: Schema.optionalKey(Schema.String),
  updated: Schema.optionalKey(Schema.String),
});
type WatchEvent = typeof WatchEvent.Type;

type Named = Pick<EventState, "account" | "calendar_event_id">;

const cancelled = (named: Named): Seen<EventState> => ({
  snapshot: {
    ...named,
    accepted: 0,
    declined: 0,
    end: null,
    guests: 0,
    my_answer: null,
    start: null,
    state: "cancelled",
    tentative: 0,
  },
  version: "cancelled",
});

/**
 * Whether the event is over. A whole day ends in the calendar's own time zone, which the event
 * does not name: a day later it is over everywhere. A series has no end of its own.
 */
const isOver = ({ end, recurrence }: WatchEvent, now: number) => {
  if (recurrence !== undefined || end === undefined) {
    return false;
  }
  return end.dateTime === undefined
    ? end.date !== undefined && Date.parse(end.date) + DAY_MS <= now
    : Date.parse(end.dateTime) <= now;
};

export const stateOf = (
  event: WatchEvent,
  now: number,
  named: Named
): Seen<EventState> => {
  if (event.status === "cancelled") {
    return cancelled(named);
  }
  const guests = (event.attendees ?? []).filter((one) => one.self !== true);
  const answered = (answer: string) =>
    guests.filter((one) => one.responseStatus === answer).length;
  const over = isOver(event, now);
  return {
    snapshot: {
      ...named,
      accepted: answered("accepted"),
      declined: answered("declined"),
      end: event.end?.dateTime ?? event.end?.date ?? null,
      guests: guests.length,
      my_answer:
        event.attendees?.find((one) => one.self === true)?.responseStatus ??
        null,
      start: event.start?.dateTime ?? event.start?.date ?? null,
      state: over ? "over" : "coming",
      tentative: answered("tentative"),
    },
    // An event is over without Google changing it.
    version: `${event.updated ?? "unchanged"}${over ? "/over" : ""}`,
  };
};

/** The event now. One that was there and is not any more was deleted: Google's cancelled. */
export const lookAtEvent = (
  { account, calendar_event_id, calendar_id }: WatchedEvent,
  before: Seen<EventState> | undefined
) => {
  const named = {
    account: account ?? before?.snapshot.account ?? "",
    calendar_event_id,
  };
  return service
    .send({
      account,
      insteadOfTools: { reason: "watch" },
      method: "GET",
      ...eventsAt(calendar_id ?? PRIMARY, calendar_event_id),
      query: {
        fields:
          "status,start,end,updated,recurrence,attendees(responseStatus,self)",
      },
    })
    .pipe(
      service.as(WatchEvent),
      Effect.flatMap((event) =>
        Clock.currentTimeMillis.pipe(
          Effect.map((now) => stateOf(event, now, named))
        )
      ),
      Effect.catchIf(
        (error) =>
          before !== undefined &&
          error._tag === "ServiceRefused" &&
          GONE.has(error.status),
        () => Effect.succeed(cancelled(named))
      )
    );
};

/** The same moment, also when Google writes it in another time zone; a day is compared as it is. */
const sameTime = (one: string | null, other: string | null) =>
  one === other ||
  (one !== null && other !== null && Date.parse(one) === Date.parse(other));

/** What a person would act on: a new time, an answer, other guests. Not a new title or colour. */
export const eventNews = (told: EventState, now: EventState) => [
  ...(sameTime(told.start, now.start) && sameTime(told.end, now.end)
    ? []
    : ["moved"]),
  ...(told.declined < now.declined ? ["guest_declined"] : []),
  ...(told.accepted < now.accepted ? ["guest_accepted"] : []),
  ...(told.tentative < now.tentative ? ["guest_tentative"] : []),
  ...(told.guests === now.guests ? [] : ["guests_changed"]),
];

export const eventWatching = watching({
  contract: eventWatchOne,
  done: ({ state }) => (state === "coming" ? undefined : state),
  every: settings.get.pipe(
    Effect.map(({ pollSeconds }) => `${pollSeconds} seconds` as const)
  ),
  look: lookAtEvent,
  news: (told, now) => (now.state === "coming" ? eventNews(told, now) : []),
  quota: quotaPerAccount(),
  withAccount: (thing) =>
    service.find(thing.account).pipe(
      Effect.map((found) => ({
        owner: ownerOf(found),
        thing: { ...thing, account: found.account },
      }))
    ),
});
