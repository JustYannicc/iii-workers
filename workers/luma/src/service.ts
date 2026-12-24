// How Luma is reached through connect: two credentials and a sign-in, so three services. Connect's
// README explains each field.
//
// - `luma-api`: Luma's official API (https://docs.luma.com). It is for hosts: a key belongs to one
//   calendar, made on that calendar's Settings → Developer page, and only a calendar on Luma Plus
//   has one. It reaches that calendar's events, guests, tickets, messages and contacts, and any
//   public event by id. What a person does as a guest of someone else's event is not in it.
// - `luma-feed`: the person's own calendar feed, the iCal link under Settings → Calendar Syncing.
//   It lists the events they host and those they registered for (going, pending approval or on the
//   waitlist). The link is a secret: its `id` is the key, and connect adds it to each request.
// - `luma`: the person signed in on luma.com, for the guest's side and check-in. web-sessions
//   keeps the session and acts on the pages; connect keeps the account. Its id is the site's,
//   which is this worker's name, as connect requires of a site's service.
import { defineService } from "connect/service";

import manifest from "../package.json" with { type: "json" };

export const service = defineService({
  api: {
    base_url: "https://public-api.luma.com",
    // https://docs.luma.com/reference/rate-limits
    limits: {
      headers: [
        {
          every_seconds: 60,
          limit: "x-ratelimit-limit",
          name: "requests",
          remaining: "x-ratelimit-remaining",
          resets: "x-ratelimit-reset",
        },
      ],
    },
  },
  auth: { in: "header", name: "x-luma-api-key", type: "api_key" },
  // Lead with the website: anyone can join events and cancel their own place there.
  // The Plus key manages one hosted calendar and the personal feed only reports changes.
  connecting: {
    key_from: {
      how: "Choose the Luma Plus calendar you manage and create a key for its events and guests.",
      url: "https://luma.com/calendar/manage/api-keys",
    },
    part_of: manifest.name,
  },
  // Was `luma` until the signed-in site took that id.
  id: "luma-api",
  // Whose the key is: the calendar it belongs to, so two calendars are two accounts. An
  // organization's key has no calendar and is not taken: name one calendar's key.
  identity: {
    id: "calendar.id",
    name: "calendar.name",
    path: "/v1/api-keys/get-self",
  },
  name: "Luma Plus hosting calendar",
});

export const feed = defineService({
  api: {
    base_url: "https://api2.luma.com",
    // The feed itself, free to read. One Luma does not know is a 404, as api2.luma.com answered a
    // made-up id.
    check: { path: "/ics/get", query: { entity: "user" }, refused: [404] },
  },
  // The link Luma shows is https://api2.luma.com/ics/get?entity=user&id=icssk-…; the key is the
  // `id` part. The feed has no who-am-I: reading it is what shows the link works.
  auth: { in: "query", name: "id", type: "api_key" },
  connecting: {
    key_from: {
      how: "In Luma settings, open Calendar Syncing and choose Add iCal Subscription. Use just the id from the private link to follow changes to your events.",
    },
    part_of: manifest.name,
  },
  id: "luma-feed",
  name: "Luma personal calendar feed",
});

export const web = defineService({
  // Connect sends nothing to it: web-sessions drives the site's pages.
  api: { base_url: "https://luma.com" },
  auth: { site: manifest.name, type: "web_session" },
  id: manifest.name,
  name: "Luma",
});
