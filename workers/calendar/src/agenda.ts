// The functions that read across accounts: the agenda, the calendars and when a person is busy.
// Each asks every connected Google account with Calendar on (or the one named) through
// google-suite's everyAccount, and says which accounts and calendars it could not read.
import { Clock, Effect } from "effect";
import { everyAccount } from "google-suite";
import { EvlogLogger, implement } from "iii-effect";

import { agenda, BadTimes, freeBusy, listCalendars } from "./contracts.ts";
import {
  CalendarList,
  EventList,
  eventsPath,
  FreeBusyAnswer,
  merged,
  rangeOf,
  shaped,
  startsAt,
  V3,
} from "./google.ts";
import type { CalendarEntry, GoogleEvent } from "./google.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import type { AgendaEvent } from "./shapes.ts";

// Google pages a calendar list 250 at a time; nobody has ten pages of calendars.
const MOST_LIST_PAGES = 10;
// The most events Google gives in one page.
const PAGE = 2500;

/** Every calendar in the account's list, following pages. */
const calendarsOf = (account: string | undefined, showHidden: boolean) =>
  Effect.gen(function* calendars() {
    const entries: CalendarEntry[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < MOST_LIST_PAGES; page += 1) {
      const list: typeof CalendarList.Type = yield* service
        .send({
          account,
          method: "GET",
          path: `${V3}/users/me/calendarList`,
          query: { maxResults: 250, pageToken, showHidden },
        })
        .pipe(service.as(CalendarList));
      entries.push(...(list.items ?? []));
      pageToken = list.nextPageToken;
      if (pageToken === undefined) {
        break;
      }
    }
    return entries;
  });

interface Window {
  readonly from: string;
  readonly to: string;
  readonly query: string | undefined;
  readonly timeZone: string | undefined;
  readonly most: number;
}

/** One calendar's events in the window, repeating ones as single occurrences, up to `most`. */
const eventsOf = (
  account: string | undefined,
  calendarId: string,
  window: Window
) =>
  Effect.gen(function* events() {
    const found: GoogleEvent[] = [];
    let pageToken: string | undefined;
    // The zone the calendar's all-day events start their day in.
    let zone = window.timeZone;
    for (;;) {
      const list: typeof EventList.Type = yield* service
        .send({
          account,
          method: "GET",
          path: eventsPath(calendarId),
          query: {
            maxResults: Math.min(PAGE, window.most - found.length),
            orderBy: "startTime",
            pageToken,
            q: window.query,
            singleEvents: true,
            timeMax: window.to,
            timeMin: window.from,
            timeZone: window.timeZone,
          },
        })
        .pipe(service.as(EventList));
      found.push(...(list.items ?? []));
      zone ??= list.timeZone;
      pageToken = list.nextPageToken;
      if (pageToken === undefined) {
        return { events: found, truncated: false, zone };
      }
      if (found.length >= window.most) {
        return { events: found.slice(0, window.most), truncated: true, zone };
      }
    }
  });

/** The calendars shown in Google Calendar: ticked in the list, and not hidden. */
const shown = (entry: CalendarEntry) =>
  entry.selected === true && entry.hidden !== true;

export const agendaLive = implement(agenda, (input) =>
  Effect.gen(function* readAgenda() {
    const log = yield* EvlogLogger;
    const current = yield* settings.get;
    const span = rangeOf(
      input,
      yield* Clock.currentTimeMillis,
      current.agendaDays
    );
    if (typeof span === "string") {
      return yield* new BadTimes({ reason: span });
    }
    const window: Window = {
      ...span,
      most: current.mostEvents,
      query: input.query,
      timeZone: input.time_zone,
    };
    const { missed, results } = yield* everyAccount(
      service.id,
      input.account,
      (account) =>
        Effect.gen(function* readAccount() {
          const ids =
            input.calendar_ids ??
            (yield* calendarsOf(account, false))
              .filter(shown)
              .map((each) => each.id);
          const read = yield* Effect.forEach(
            ids,
            (id) =>
              Effect.result(eventsOf(account, id, window)).pipe(
                Effect.map((result) => ({ id, result }))
              ),
            { concurrency: current.concurrency }
          );
          const failures = read.flatMap(({ id, result }) =>
            result._tag === "Failure" ? [{ failure: result.failure, id }] : []
          );
          // Not one calendar answered: the account's trouble, not the calendars'.
          const [first] = failures;
          if (first !== undefined && failures.length === read.length) {
            return yield* Effect.fail(first.failure);
          }
          return {
            failures,
            read: read.flatMap(({ id, result }) =>
              result._tag === "Success" ? [{ id, ...result.success }] : []
            ),
          };
        }),
      { concurrency: current.concurrency }
    );
    // Sorted by the moment each starts, so calendars in different time zones interleave rightly;
    // an all-day event before a timed one that starts at the same moment.
    const events: AgendaEvent[] = results
      .flatMap(({ account, value }) =>
        value.read.flatMap(({ events: found, id, zone }) =>
          found.map((event) => {
            const one = { ...shaped(id, event), account };
            return { at: startsAt(one.when, zone), event: one };
          })
        )
      )
      .toSorted(
        (a, b) =>
          a.at - b.at ||
          Number(b.event.when?.all_day ?? false) -
            Number(a.event.when?.all_day ?? false)
      )
      .map(({ event }) => event);
    const missedCalendars = results.flatMap(({ account, value }) =>
      value.failures.map(({ failure, id }) => ({
        account,
        calendar_id: id,
        reason: failure.message,
      }))
    );
    const truncated = results.some(({ value }) =>
      value.read.some((each) => each.truncated)
    );
    // Counts only: titles, guests and calendar ids (often a person's address) stay off the event.
    log.set({
      agenda: {
        calendars: results.reduce(
          (sum, { value }) => sum + value.read.length,
          0
        ),
        calendars_missed: missedCalendars.length,
        events: events.length,
        truncated,
      },
    });
    return {
      events,
      missed,
      missed_calendars: missedCalendars,
      truncated,
    };
  })
);

export const listCalendarsLive = implement(listCalendars, (input) =>
  Effect.gen(function* list() {
    const log = yield* EvlogLogger;
    const current = yield* settings.get;
    const { missed, results } = yield* everyAccount(
      service.id,
      input.account,
      (account) => calendarsOf(account, true),
      { concurrency: current.concurrency }
    );
    const calendars = results.flatMap(({ account, value }) =>
      value.map((entry) => ({
        access_role: entry.accessRole,
        account,
        color: entry.backgroundColor ?? null,
        hidden: entry.hidden ?? false,
        id: entry.id,
        primary: entry.primary ?? false,
        selected: entry.selected ?? false,
        summary: entry.summaryOverride ?? entry.summary ?? entry.id,
        time_zone: entry.timeZone ?? null,
      }))
    );
    log.set({ calendars: { count: calendars.length } });
    return { calendars, missed };
  })
);

export const freeBusyLive = implement(freeBusy, (input) =>
  Effect.gen(function* busy() {
    const log = yield* EvlogLogger;
    const current = yield* settings.get;
    const span = rangeOf(
      input,
      yield* Clock.currentTimeMillis,
      current.agendaDays
    );
    if (typeof span === "string") {
      return yield* new BadTimes({ reason: span });
    }
    const items = (input.calendar_ids ?? ["primary"]).map((id) => ({ id }));
    const { missed, results } = yield* everyAccount(
      service.id,
      input.account,
      (account) =>
        service
          .send({
            account,
            body: { items, timeMax: span.to, timeMin: span.from },
            method: "POST",
            path: `${V3}/freeBusy`,
          })
          .pipe(service.as(FreeBusyAnswer)),
      { concurrency: current.concurrency }
    );
    const accounts = results.map(({ account, value }) => ({
      account,
      calendars: Object.entries(value.calendars ?? {}).map(([id, each]) => ({
        busy: each.busy ?? [],
        calendar_id: id,
        errors: (each.errors ?? []).map((error) => error.reason),
      })),
    }));
    const all = merged(
      accounts.flatMap((each) => each.calendars.flatMap((cal) => cal.busy))
    );
    const complete = accounts.every((each) =>
      each.calendars.every((cal) => cal.errors.length === 0)
    );
    log.set({
      free_busy: {
        busy: all.length,
        complete,
        calendars: accounts.reduce(
          (sum, each) => sum + each.calendars.length,
          0
        ),
      },
    });
    return {
      accounts,
      busy: all,
      complete,
      from: span.from,
      missed,
      to: span.to,
    };
  })
);
