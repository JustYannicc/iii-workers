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
    // Google's one scope for all of Calendar: events, busy times, the list of calendars, calendars
    // themselves, who they are shared with, and the settings. One line on Google's page, and nobody
    // signs in again for a function added later.
    // https://developers.google.com/workspace/calendar/api/auth
    scopes: ["https://www.googleapis.com/auth/calendar"],
  })
);
