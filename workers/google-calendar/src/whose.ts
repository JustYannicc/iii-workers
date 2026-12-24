// Whose a calendar is, as far as its address says, and how a line names it.
import { PRIMARY } from "./google.ts";
import { whole } from "./words.ts";

/**
 * How the address of a calendar somebody made beside their own ends
 * (https://workspaceupdates.googleblog.com/2020/05/change-to-format-of-secondary-calendar.html). A
 * person's own calendar has their address
 * (https://developers.google.com/workspace/calendar/api/concepts/events-calendars).
 */
const MADE = "@group.calendar.google.com";

/** Whether the address is that of a calendar made beside people's own, which is no person's day. */
export const isMade = (calendarId: string) => calendarId.endsWith(MADE);

/**
 * A calendar by its name, whole, since another may begin the same; and by its address where that is
 * a person's, or anything else nobody can tell from a person's.
 */
export const calendarCalled = (name: string, id: string = PRIMARY) =>
  id === PRIMARY || isMade(id) || id === name
    ? whole(name)
    : `${whole(name)} of ${whole(id)}`;

/** How much of a made calendar's address tells it from another: the end, since many begin alike. */
const TELLING = 8;

/**
 * The same where the calendar itself is changed, shared or deleted: two may have one name, so a made
 * one comes with the end of its id, as its settings in Google Calendar show it.
 */
export const calendarItself = (name: string, id: string = PRIMARY) => {
  if (id === PRIMARY) {
    return `${whole(name)}, the account's own`;
  }
  if (!isMade(id)) {
    return calendarCalled(name, id);
  }
  const own = id.slice(0, -MADE.length);
  return `${whole(name)} (id ${own.length > TELLING ? `…${own.slice(-TELLING)}` : own})`;
};
