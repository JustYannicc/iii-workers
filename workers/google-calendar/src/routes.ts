// A calendar to and from an .ics file: what Google Calendar's own pages do, made of the API calls
// it takes.
import { given } from "connect/service";
import { Clock, Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { BadTimes } from "./common.ts";
import { createAnyEvent } from "./event-asks-contracts.ts";
import { GoogleCalendar } from "./google-resources.ts";
import {
  EventList,
  eventsAt,
  GoogleEvent,
  PRIMARY,
  under,
  V3,
} from "./google.ts";
import { withDuration } from "./ics-duration.ts";
import { writeIcs } from "./ics-write.ts";
import { readIcs } from "./ics.ts";
import type { IcsEvent } from "./ics.ts";
import { exportCalendar, importIcs } from "./route-contracts.ts";
import { service } from "./service.ts";
import { neverAnothersPrimary, notPublic } from "./sharing.ts";
import { takesAll } from "./takes.ts";
import { withSeconds } from "./time-math.ts";
import { calendarZone } from "./times.ts";
import { withUid } from "./uid.ts";

/** Each UID's first event; the rest are named, since a later one would replace the first. */
const oncePerUid = (events: readonly IcsEvent[]) => {
  const first = new Map<string, IcsEvent>();
  const again: { reason: string; uid: string }[] = [];
  for (const event of events) {
    if (first.has(event.uid)) {
      again.push({
        reason: "an earlier event of the file has the same UID",
        uid: event.uid,
      });
    } else {
      first.set(event.uid, event);
    }
  }
  return { again, events: [...first.values()] };
};

type Time = Readonly<Record<string, string>>;

/** Google expands a repeating event in its zone, and needs one: a UTC start repeats in UTC. */
const zoned = (time: Time, repeats: boolean, zone: string | undefined) => {
  if (time.dateTime === undefined || time.timeZone !== undefined) {
    return time;
  }
  if (time.dateTime.endsWith("Z")) {
    return repeats ? { ...time, timeZone: "UTC" } : time;
  }
  return { ...time, timeZone: zone ?? "UTC" };
};

/** Imports one event, or hands back the one the calendar has under its UID. */
const importOne = Effect.fnUntraced(function* importOne(
  account: string | undefined,
  calendarId: string,
  event: IcsEvent,
  zone: string | undefined
) {
  const there = yield* withUid(account, calendarId, event.uid);
  if (there !== undefined) {
    return { deleted: there.deleted, id: there.event_id, isNew: false };
  }
  const repeats = event.recurrence.length > 0;
  const start = zoned(event.start, repeats, zone);
  const span =
    "duration" in event
      ? Option.getOrUndefined(withDuration(start, event.duration))
      : { end: zoned(event.end, repeats, zone), start };
  if (span === undefined) {
    return yield* new BadTimes({
      reason: "its duration cannot be applied in the calendar's time zone",
    });
  }
  const made = yield* service
    .send({
      account,
      body: given({
        description: event.description,
        end: span.end,
        iCalUID: event.uid,
        location: event.location,
        recurrence: repeats ? event.recurrence : undefined,
        start: span.start,
        summary: event.summary,
        visibility: event.isPrivate ? "private" : undefined,
      }),
      method: "POST",
      ...under(eventsAt(calendarId), "import"),
    })
    .pipe(service.as(GoogleEvent));
  return { deleted: false, id: made.id, isNew: true };
});

export const importIcsLive = implement(importIcs, (input) =>
  Effect.gen(function* importFile() {
    yield* takesAll(importIcs, input);
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    const { events: found, unreadable } = readIcs(input.ics);
    const { again, events } = oncePerUid(found);
    yield* neverAnothersPrimary(input.account, calendarId);
    yield* notPublic(input.account, calendarId, createAnyEvent);
    // A time the file names no zone for is meant in the calendar's; when the calendar does not
    // say, those events fail rather than land hours off.
    const calendar = events.some((each) => each.floating)
      ? yield* Effect.result(calendarZone(input.account, calendarId))
      : undefined;
    const zone = calendar?._tag === "Success" ? calendar.success : undefined;
    const noZone =
      calendar?._tag === "Failure"
        ? `the calendar's time zone, which its floating times need, could not be read: ${calendar.failure.message}`
        : undefined;
    const failedEarly = events.flatMap(({ floating, uid }) =>
      floating && noZone !== undefined ? [{ reason: noZone, uid }] : []
    );
    const sendable = events.filter(
      ({ floating }) => !floating || noZone === undefined
    );
    const results = yield* Effect.all(
      sendable.map((event) =>
        importOne(input.account, calendarId, event, zone).pipe(
          Effect.result,
          Effect.map((result) => ({ result, uid: event.uid }))
        )
      ),
      // A few at once: a long file must not outlast the call.
      { concurrency: 4 }
    );
    const done = results.flatMap(({ result, uid }) =>
      result._tag === "Success" ? [{ ...result.success, uid }] : []
    );
    const imported = done.flatMap(({ id, isNew, uid }) =>
      isNew ? [{ id, uid }] : []
    );
    const already_there = done.flatMap(({ deleted, id, isNew, uid }) =>
      isNew ? [] : [{ deleted, id, uid }]
    );
    const failed = [
      ...again,
      ...failedEarly,
      ...results.flatMap(({ result, uid }) =>
        result._tag === "Failure"
          ? [{ reason: result.failure.message, uid }]
          : []
      ),
    ];
    log.set({
      imported: {
        already_there: already_there.length,
        failed: failed.length,
        imported: imported.length,
        unreadable: unreadable.length,
      },
    });
    return { already_there, failed, imported, unreadable };
  })
);

// 10 pages of Google's largest page.
const MOST_PAGES = 10;
const PAGE = 2500;

export const exportCalendarLive = implement(exportCalendar, (input) =>
  Effect.gen(function* exportFile() {
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    const calendar = yield* service
      .send({
        account: input.account,
        method: "GET",
        params: { calendarId },
        path: `${V3}/calendars/{calendarId}`,
      })
      .pipe(service.as(GoogleCalendar));
    const events: GoogleEvent[] = [];
    let pageToken: string | undefined;
    let truncated = false;
    for (let page = 0; page < MOST_PAGES; page += 1) {
      const list: typeof EventList.Type = yield* service
        .send({
          account: input.account,
          method: "GET",
          ...eventsAt(calendarId),
          query: {
            maxResults: PAGE,
            pageToken,
            timeMax: input.to === undefined ? undefined : withSeconds(input.to),
            timeMin:
              input.from === undefined ? undefined : withSeconds(input.from),
          },
        })
        .pipe(service.as(EventList));
      events.push(...(list.items ?? []));
      pageToken = list.nextPageToken;
      if (pageToken === undefined) {
        break;
      }
      truncated = page === MOST_PAGES - 1;
    }
    const now = new Date(yield* Clock.currentTimeMillis);
    const ics = writeIcs(calendar.summary ?? calendar.id, events, now);
    log.set({ exported: { events: events.length, truncated } });
    return { events: events.length, ics, truncated };
  })
);
