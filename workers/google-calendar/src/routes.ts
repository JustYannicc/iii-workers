// Copying an event, and a calendar to and from an .ics file: what Google Calendar's own pages do,
// made of the API calls it takes.
import { randomUUID } from "node:crypto";

import { Clock, Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import { BadTimes } from "./common.ts";
import { PRIMARY, read } from "./events.ts";
import { GoogleCalendar } from "./google-resources.ts";
import {
  EventList,
  eventsPath,
  GoogleEvent,
  shaped,
  V3,
  withSeconds,
} from "./google.ts";
import { readIcs, writeIcs } from "./ics.ts";
import {
  duplicateEvent,
  exportCalendar,
  importIcs,
} from "./route-contracts.ts";
import { service } from "./service.ts";
import { calendarZone, meetRequest, timesOf } from "./times.ts";

const timeOnly = (time: GoogleEvent["start"]) =>
  time === undefined
    ? undefined
    : given({
        date: time.date,
        dateTime: time.dateTime,
        timeZone: time.timeZone,
      });

export const duplicateEventLive = implement(duplicateEvent, (input) =>
  Effect.gen(function* duplicate() {
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    if ((input.start === undefined) !== (input.end === undefined)) {
      return yield* new BadTimes({
        reason: "give both start and end, or neither",
      });
    }
    const original = yield* read(input.account, calendarId, input.id);
    const target = input.destination ?? calendarId;
    const times = yield* timesOf(input.account, target, input);
    const meet = original.hangoutLink !== undefined;
    const copy = yield* service
      .send({
        account: input.account,
        body: given({
          attendees: original.attendees
            ?.filter((each) => each.self !== true && each.email !== undefined)
            .map((each) =>
              given({ email: each.email, optional: each.optional })
            ),
          colorId: original.colorId,
          conferenceData: meet ? meetRequest(randomUUID()) : undefined,
          description: original.description,
          end: times.end ?? timeOnly(original.end),
          location: original.location,
          recurrence: original.recurrence,
          start: times.start ?? timeOnly(original.start),
          summary: original.summary,
          transparency: original.transparency,
          visibility: original.visibility,
        }),
        method: "POST",
        path: eventsPath(target),
        query: {
          conferenceDataVersion: meet ? 1 : undefined,
          sendUpdates: input.send_updates,
        },
      })
      .pipe(service.as(GoogleEvent));
    log.set({ duplicated: { event_id: copy.id, from: input.id } });
    return shaped(target, copy);
  })
);

export const importIcsLive = implement(importIcs, (input) =>
  Effect.gen(function* importFile() {
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    const { events, unreadable } = readIcs(input.ics);
    // A time the file names no zone for is meant in the calendar's.
    const zone = events.some((each) => each.floating)
      ? yield* calendarZone(input.account, calendarId).pipe(
          Effect.orElseSucceed(() => "UTC")
        )
      : undefined;
    const zoned = (time: Readonly<Record<string, string>>) =>
      time.dateTime !== undefined &&
      time.timeZone === undefined &&
      !time.dateTime.endsWith("Z")
        ? { ...time, timeZone: zone ?? "UTC" }
        : time;
    const results = yield* Effect.all(
      events.map((event) =>
        service
          .send({
            account: input.account,
            body: given({
              description: event.description,
              end: zoned(event.end),
              iCalUID: event.uid,
              location: event.location,
              recurrence:
                event.recurrence.length === 0 ? undefined : event.recurrence,
              start: zoned(event.start),
              summary: event.summary,
            }),
            method: "POST",
            path: `${eventsPath(calendarId)}/import`,
          })
          .pipe(
            service.as(GoogleEvent),
            Effect.result,
            Effect.map((result) => ({ result, uid: event.uid }))
          )
      )
    );
    const imported = results.flatMap(({ result, uid }) =>
      result._tag === "Success" ? [{ id: result.success.id, uid }] : []
    );
    const failed = results.flatMap(({ result, uid }) =>
      result._tag === "Failure" ? [{ reason: result.failure.message, uid }] : []
    );
    log.set({
      imported: {
        failed: failed.length,
        imported: imported.length,
        unreadable: unreadable.length,
      },
    });
    return { failed, imported, unreadable };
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
        path: `${V3}/calendars/${encodeURIComponent(calendarId)}`,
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
          path: eventsPath(calendarId),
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
