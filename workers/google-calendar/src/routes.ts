// Copying an event, and a calendar to and from an .ics file: what Google Calendar's own pages do,
// made of the API calls it takes.
import { randomUUID } from "node:crypto";

import { given } from "connect/service";
import { Clock, Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { BadTimes } from "./common.ts";
import { PRIMARY, read } from "./events.ts";
import { GoogleCalendar } from "./google-resources.ts";
import {
  EventList,
  eventsAt,
  GoogleEvent,
  shaped,
  under,
  V3,
} from "./google.ts";
import { writeIcs } from "./ics-write.ts";
import { readIcs } from "./ics.ts";
import {
  duplicateEvent,
  exportCalendar,
  importIcs,
} from "./route-contracts.ts";
import { service } from "./service.ts";
import { withSeconds } from "./time-math.ts";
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
    // A repeating copy at new moments needs a zone, as its original's rules do.
    const times = yield* timesOf(input.account, target, {
      ...input,
      recurrence: original.recurrence,
    });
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
          attachments: original.attachments,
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
          eventLabelVersion:
            original.eventLabelId === undefined ? undefined : 1,
          sendUpdates: input.send_updates,
          supportsAttachments:
            original.attachments === undefined ? undefined : true,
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
    // Google expands a repeating event in its zone, and needs one: a UTC start repeats in UTC.
    const zoned = (
      time: Readonly<Record<string, string>>,
      repeats: boolean
    ) => {
      if (time.dateTime === undefined || time.timeZone !== undefined) {
        return time;
      }
      if (time.dateTime.endsWith("Z")) {
        return repeats ? { ...time, timeZone: "UTC" } : time;
      }
      return { ...time, timeZone: zone ?? "UTC" };
    };
    const failedEarly =
      noZone === undefined
        ? []
        : events
            .filter((each) => each.floating)
            .map((each) => ({ reason: noZone, uid: each.uid }));
    const sendable =
      noZone === undefined ? events : events.filter((each) => !each.floating);
    const results = yield* Effect.all(
      sendable.map((event) => {
        const repeats = event.recurrence.length > 0;
        return service
          .send({
            account: input.account,
            body: given({
              description: event.description,
              end: zoned(event.end, repeats),
              iCalUID: event.uid,
              location: event.location,
              recurrence:
                event.recurrence.length === 0 ? undefined : event.recurrence,
              start: zoned(event.start, repeats),
              summary: event.summary,
            }),
            method: "POST",
            ...under(eventsAt(calendarId), "import"),
          })
          .pipe(
            service.as(GoogleEvent),
            Effect.result,
            Effect.map((result) => ({ result, uid: event.uid }))
          );
      }),
      // A few at once: a long file must not outlast the call.
      { concurrency: 4 }
    );
    const imported = results.flatMap(({ result, uid }) =>
      result._tag === "Success" ? [{ id: result.success.id, uid }] : []
    );
    const failed = [
      ...failedEarly,
      ...results.flatMap(({ result, uid }) =>
        result._tag === "Failure"
          ? [{ reason: result.failure.message, uid }]
          : []
      ),
    ];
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
