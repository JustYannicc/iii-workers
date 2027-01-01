// One calendar's part of the agenda. Only a page differs between the two ways.
import { UnexpectedAnswer } from "connect/service";
import { byRoute, Route } from "connect/tools";
import { Effect } from "effect";

import { EventList, eventsAt } from "./google.ts";
import type { GoogleEvent } from "./google.ts";
import { service } from "./service.ts";
import { pageByTools } from "./tools.ts";
import type { Window as ToolWindow } from "./tools.ts";

// The most events Google gives in one page.
const PAGE = 2500;
// Bound the work even if Google keeps offering another empty page.
const MOST_PAGES = 10;

export interface AgendaWindow {
  readonly from: string;
  readonly to: string;
  readonly query: string | undefined;
  readonly timeZone: string | undefined;
  readonly most: number;
  readonly tools: ToolWindow;
}

/** One calendar's events in the window, repeating ones as single occurrences, up to `most`. */
export const eventsOf = (
  account: string | undefined,
  calendarId: string,
  window: AgendaWindow,
  calendarZone?: string
) =>
  Effect.gen(function* events() {
    const found: GoogleEvent[] = [];
    const byTools = (yield* Route) === "tools";
    let pageToken: string | undefined;
    // The zone the calendar's all-day events start their day in.
    let zone = window.timeZone ?? calendarZone;
    for (let page = 1; ; page += 1) {
      const previousZone = zone;
      const token: string | undefined = pageToken;
      const list: typeof EventList.Type = yield* byRoute({
        api: () =>
          service
            .send({
              account,
              method: "GET",
              ...eventsAt(calendarId),
              query: {
                maxResults: Math.min(PAGE, window.most - found.length),
                orderBy: "startTime",
                pageToken: token,
                q: window.query,
                singleEvents: true,
                timeMax: window.to,
                timeMin: window.from,
                timeZone: window.timeZone,
              },
            })
            .pipe(service.as(EventList)),
        tools: () =>
          pageByTools(
            account,
            calendarId,
            window.tools,
            window.most - found.length,
            token,
            previousZone
          ),
      });
      found.push(...(list.items ?? []));
      zone ??= list.timeZone;
      if (
        byTools &&
        zone === undefined &&
        list.items?.some((each) => each.start?.date !== undefined) === true
      ) {
        return yield* new UnexpectedAnswer({
          service: service.service.name,
          reason:
            "Google did not give the calendar time zone for an all-day event.",
        });
      }
      pageToken = list.nextPageToken;
      if (pageToken === undefined) {
        return { events: found, truncated: false, zone };
      }
      if (found.length >= window.most || (byTools && page >= MOST_PAGES)) {
        return { events: found.slice(0, window.most), truncated: true, zone };
      }
    }
  });
