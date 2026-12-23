// Whether a calendar has an event under a UID already, which importing that UID would replace.
import { Effect } from "effect";

import { CannotTellUid } from "./common.ts";
import { EventList, eventsAt } from "./google.ts";
import type { GoogleEvent } from "./google.ts";
import { service } from "./service.ts";

// Google may answer a page with fewer events than it holds, or none, while more follow
// (https://developers.google.com/workspace/calendar/api/v3/reference/events/list#maxResults).
const MOST_PAGES = 10;

const foundAs = ({ id, recurringEventId, status }: GoogleEvent) => ({
  deleted: status === "cancelled",
  // A date changed on its own comes with its series' UID.
  event_id: recurringEventId ?? id,
});

/**
 * The event the calendar has under this UID, in its bin too, or undefined for none. Fails with
 * CannotTellUid when Google has more pages than are read, or answers one without its list.
 */
export const withUid = Effect.fnUntraced(function* withUid(
  account: string | undefined,
  calendarId: string,
  uid: string
) {
  let deleted: GoogleEvent | undefined;
  let pageToken: string | undefined;
  for (let page = 0; page < MOST_PAGES; page += 1) {
    const { items, nextPageToken }: typeof EventList.Type = yield* service
      .send({
        account,
        method: "GET",
        ...eventsAt(calendarId),
        query: { iCalUID: uid, pageToken, showDeleted: true },
      })
      .pipe(service.as(EventList));
    const there = items?.find(({ status }) => status !== "cancelled");
    if (there !== undefined) {
      return foundAs(there);
    }
    deleted ??= items?.[0];
    if (items === undefined) {
      break;
    }
    if (nextPageToken === undefined) {
      return deleted && foundAs(deleted);
    }
    pageToken = nextPageToken;
  }
  return deleted === undefined
    ? yield* new CannotTellUid({
        function_id: "google-calendar::events::create",
      })
    : foundAs(deleted);
});
