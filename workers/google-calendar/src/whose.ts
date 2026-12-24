// Whose a calendar is, as far as its address says, and how a line names it.
import { exact, line, plainId } from "person-approval/line";

/** Google's word for the account's own calendar. */
export const PRIMARY = "primary";

/**
 * How the address of a calendar somebody made beside their own ends
 * (https://workspaceupdates.googleblog.com/2020/05/change-to-format-of-secondary-calendar.html). A
 * person's own calendar has their address
 * (https://developers.google.com/workspace/calendar/api/concepts/events-calendars).
 */
const MADE = "@group.calendar.google.com";

/** Whether the address is that of a calendar made beside people's own, which is no person's day. */
export const isMade = (calendarId: string) => calendarId.endsWith(MADE);

/** Whether a person would take two names for one. */
export const isSameName = (one: string, other: string) =>
  one.trim().toLowerCase() === other.trim().toLowerCase();

/** How much of a made calendar's address tells it from another: the end, since many begin alike. */
const TELLING = 8;

/**
 * A calendar by its name, whole. Two may have one name, so a made one comes with the end of its id,
 * as its settings in Google Calendar show it, and any other with its address: a person's, or one
 * nobody can tell from a person's. The account's own, when the call names no calendar, comes alone.
 * Without `withId` a made one comes by its name alone, where another name beside it tells it apart.
 */
export const calendarCalled = (
  name: string,
  id: string = PRIMARY,
  withId = true
) => {
  if (id === PRIMARY || id === name) {
    return exact(name);
  }
  if (!isMade(id)) {
    return line`${exact(name)} of ${exact(id)}`;
  }
  if (!withId) {
    return exact(name);
  }
  const its = id.slice(0, -MADE.length);
  return its.length > TELLING
    ? line`${exact(name)} (id …${plainId(its.slice(-TELLING))})`
    : line`${exact(name)} (id ${plainId(its)})`;
};
