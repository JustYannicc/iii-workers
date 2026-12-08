// How Google Calendar signs people in and where its API lives. Calendar is one service of the
// Google suite: one Google sign-in serves Gmail, Drive, Calendar and any other Google service a
// person turns on.
import { defineService, suites } from "signalbox-connect/service";

export const service = defineService(
  suites.google({
    // Calendar v3 lives under /calendar/v3 on this origin.
    base_url: "https://www.googleapis.com",
    id: "google-calendar",
    name: "Google Calendar",
    // The narrowest set that covers the functions
    // (https://developers.google.com/workspace/calendar/api/auth):
    // - calendar.events: read events on every calendar, create them, answer invitations. Not
    //   sharing, deleting calendars or changing their settings.
    // - calendar.calendarlist.readonly: the calendars a person has in their list, which are shown,
    //   and their time zones.
    // - calendar.events.freebusy: busy times on calendars the account can see.
    // Adding one later makes every account sign in again.
    scopes: [
      "https://www.googleapis.com/auth/calendar.events",
      "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
      "https://www.googleapis.com/auth/calendar.events.freebusy",
    ],
  })
);
