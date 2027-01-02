// How Google Calendar signs people in and where its API lives. Calendar is one service of the
// Google suite: one Google sign-in serves Gmail, Drive, Calendar and any other Google service a
// person turns on.
import { defineService, suites } from "connect/service";

import { WITHOUT_TOOL } from "./without-tool.ts";

const google = suites.google({
  limits: {
    headers: [],
    published: "allows 600 requests a minute for each person",
  },
  // Calendar v3 lives under /calendar/v3 on this origin.
  about: "See and change events and calendars",
  base_url: "https://www.googleapis.com",
  id: "google-calendar",
  vendor_reads: [
    "google-calendar::events::list",
    "google-calendar::events::get",
    "google-calendar::calendars::list",
    "google-calendar::free-busy",
  ],
  vendor_sites: ["calendar.google.com"],
  name: "Google Calendar",
  // Google's one scope for all of Calendar: events, busy times, the list of calendars, calendars
  // themselves, who they are shared with, and the settings. One line on Google's page, and nobody
  // signs in again for a function added later.
  // https://developers.google.com/workspace/calendar/api/auth
  scopes: ["https://www.googleapis.com/auth/calendar"],
});

export const service = defineService(
  {
    ...google,
    // The version of an event a change is meant for: Google refuses it once the event has another.
    // https://developers.google.com/workspace/calendar/api/guides/version-resources
    api: { ...google.api, send_headers: ["if-match"] },
  },
  { withoutTool: WITHOUT_TOOL }
);
