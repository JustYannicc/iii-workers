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
