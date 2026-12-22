// How Google Calendar signs people in and where its API lives. Calendar is one service of the
// Google suite: one Google sign-in serves Gmail, Drive, Calendar and any other Google service a
// person turns on.
import { defineService, suites } from "connect/service";

export const service = defineService(
  suites.google({
    // Calendar v3 lives under /calendar/v3 on this origin.
    about: "See and change events and calendars",
    base_url: "https://www.googleapis.com",
    id: "google-calendar",
    name: "Google Calendar",
    // The narrowest set that covers the functions, each checked on its method's reference page
    // (https://developers.google.com/workspace/calendar/api/auth). Google's one `calendar` scope
    // would cover them all; these six say what each part may do:
    // - calendar.events: every calendar's events: read, create, change, move, import, delete, answer.
    // - calendar.events.freebusy: busy times on calendars the account can see.
    // - calendar.calendarlist: the account's list of calendars: read, add, change, remove.
    // - calendar.calendars: calendars themselves: read, create, change, delete, clear, transfer.
    // - calendar.acls: who a calendar is shared with: read, share, change, stop sharing.
    // - calendar.settings.readonly: the account's Calendar settings, read only.
    // Colours are readable with any of them. Adding one later makes every account sign in again.
    scopes: [
      "https://www.googleapis.com/auth/calendar.events",
      "https://www.googleapis.com/auth/calendar.events.freebusy",
      "https://www.googleapis.com/auth/calendar.calendarlist",
      "https://www.googleapis.com/auth/calendar.calendars",
      "https://www.googleapis.com/auth/calendar.acls",
      "https://www.googleapis.com/auth/calendar.settings.readonly",
    ],
  })
);
