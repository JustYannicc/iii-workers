// The functions that read across accounts: the agenda, the calendars and when a person is busy.
// Each asks every connected Google account with Calendar on (or the one named) through
// google-suite's everyAccount, and says which accounts and calendars it could not read.
import { byRoute, onItsWay } from "connect/tools";
import { Clock, Effect } from "effect";
import { everyAccount } from "google-suite";
import { EvlogLogger, implement } from "iii-effect";

import { agendaCalendars } from "./agenda-calendars.ts";
import { eventsOf } from "./agenda-events.ts";
import type { AgendaWindow } from "./agenda-events.ts";
import { agenda, BadTimes, freeBusy, listCalendars } from "./contracts.ts";
import { entryOf } from "./google-resources.ts";
import { FreeBusyAnswer, toEvent, V3 } from "./google.ts";
import { listed } from "./listed.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import type { AgendaEvent } from "./shapes.ts";
import { merged, rangeOf, startsAt } from "./time-math.ts";
import { calendarsByTools, toolEntryOf } from "./tool-calendars.ts";
import { unsupported } from "./tools.ts";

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
    // Keep the same tool arguments if Google asks the person and the call runs again.
    const defaultWeek =
      input.from === undefined &&
      input.to === undefined &&
      (input.days ?? current.agendaDays) === 7;
    const window: AgendaWindow = {
      tools: {
        ...(input.from !== undefined && { from: span.from }),
        ...(!defaultWeek && { to: span.to }),
        query: input.query,
        time_zone: input.time_zone,
      },
      ...span,
      most: current.mostEvents,
      query: input.query,
      timeZone: input.time_zone,
    };
    const forAccount = agendaCalendars(
      input.calendar_ids,
      window.tools,
      !defaultWeek && input.from === undefined && input.to === undefined
    );
    const { missed, results } = yield* everyAccount(
      service.id,
      input.account,
      (account) => {
        const { choose, settle } = forAccount(account);
        return Effect.gen(function* readAccount() {
          const calendars = yield* choose;
          const read = yield* Effect.forEach(
            calendars.entries,
            ({ id, timeZone }: { id: string; timeZone?: string }) =>
              Effect.result(eventsOf(account, id, window, timeZone)).pipe(
                Effect.map((result) => ({ id, result }))
              ),
            { concurrency: current.concurrency }
          );
          const failures = read.flatMap(({ id, result }) =>
            result._tag === "Failure" ? [{ failure: result.failure, id }] : []
          );
          const question = failures.find(
            ({ failure }) => failure._tag === "QuestionOpen"
          );
          if (question !== undefined) {
            return yield* Effect.fail(question.failure);
          }
          // Not one calendar answered: the account's trouble, not the calendars'.
          const [first] = failures;
          if (first !== undefined && failures.length === read.length) {
            return yield* Effect.fail(first.failure);
          }
          return {
            automatic: calendars.automatic,
            more: calendars.truncated,
            failures,
            read: read.flatMap(({ id, result }) =>
              result._tag === "Success" ? [{ id, ...result.success }] : []
            ),
          };
        }).pipe(
          onItsWay(service, account),
          // Also release a turn if choosing a route or a calendar fails,
          // is interrupted or stops for Google's question.
          Effect.ensuring(settle)
        );
      },
      { concurrency: current.concurrency }
    );
    // Sorted by the moment each starts, so calendars in different time zones interleave rightly;
    // an all-day event before a timed one that starts at the same moment.
    const events: AgendaEvent[] = results
      .flatMap(({ account, value }) =>
        value.read.flatMap(({ events: found, id, zone }) =>
          found.map((event) => {
            const one = { ...toEvent(id, event), account };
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
    const moreCalendars = results.some(({ value }) => value.more);
    const ticksUnknown = results.some(({ value }) => value.automatic);
    const truncated =
      moreCalendars ||
      results.some(({ value }) => value.read.some((each) => each.truncated));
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
      ...(ticksUnknown && { ticks_unknown: true as const }),
      ...(moreCalendars && { more_calendars: true as const }),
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
      (account) =>
        byRoute({
          api: () =>
            listed(account, true).pipe(
              Effect.map(({ entries }) => ({
                entries: entries.map(entryOf),
                truncated: false,
              }))
            ),
          tools: () =>
            calendarsByTools(account).pipe(
              Effect.map(({ entries, truncated }) => ({
                entries: entries.map(toolEntryOf),
                truncated,
              }))
            ),
        }).pipe(onItsWay(service, account)),
      { concurrency: current.concurrency }
    );
    const calendars = results.flatMap(({ account, value }) =>
      value.entries.map((entry) => ({ ...entry, account }))
    );
    log.set({ calendars: { count: calendars.length } });
    return {
      calendars,
      missed,
      ...(results.some(({ value }) => value.truncated) && {
        truncated: true as const,
      }),
    };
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
        byRoute({
          api: () =>
            service
              .send({
                account,
                body: { items, timeMax: span.to, timeMin: span.from },
                method: "POST",
                path: `${V3}/freeBusy`,
                reads: true,
              })
              .pipe(service.as(FreeBusyAnswer)),
          tools: () =>
            unsupported(
              "Google’s tools suggest free slots. They cannot give exact busy intervals without reading event details."
            ),
        }).pipe(onItsWay(service, account)),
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
    const complete =
      missed.length === 0 &&
      accounts.every((each) =>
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
