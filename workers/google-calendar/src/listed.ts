// The calendars in an account's list, and how many of them a person knows by one name.
import { Effect } from "effect";

import { CalendarList } from "./google-resources.ts";
import type { CalendarEntry } from "./google-resources.ts";
import { V3 } from "./google.ts";
import { service } from "./service.ts";
import { isSameName } from "./whose.ts";

// Google pages a calendar list 250 at a time; nobody has ten pages of calendars.
const MOST_LIST_PAGES = 10;

/**
 * Every calendar in the account's list, following pages, and whether that is all of them: a page
 * without its list, or one page more than are read, leaves some out.
 */
export const listed = (account: string | undefined, showHidden: boolean) =>
  Effect.gen(function* calendars() {
    const entries: CalendarEntry[] = [];
    let isWhole = true;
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
      isWhole &&= list.items !== undefined;
      pageToken = list.nextPageToken;
      if (pageToken === undefined) {
        return { entries, isWhole };
      }
    }
    return { entries, isWhole: false };
  });

/**
 * How many calendars of the account's list are called `name`, `id` itself always counted, by their
 * own name or the one the person gave them there; null when Google does not give the whole list.
 */
export const calledSo = (
  account: string | undefined,
  id: string,
  name: string
) =>
  listed(account, true).pipe(
    Effect.map(({ entries, isWhole }) => {
      const others = entries.filter(
        (each) =>
          each.id.toLowerCase() !== id.toLowerCase() &&
          [each.summary, each.summaryOverride].some(
            (called) => called !== undefined && isSameName(called, name)
          )
      );
      return isWhole ? others.length + 1 : null;
    })
  );
