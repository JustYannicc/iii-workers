// How Luma is reached through connect: two credentials, so two services. Connect's README explains
// each field.
//
// - `luma`: Luma's official API (https://docs.luma.com). It is for hosts: a key belongs to one
//   calendar, made on that calendar's Settings → Developer page, and only a calendar on Luma Plus
//   has one. It reaches that calendar's events, guests, tickets, messages and contacts, and any
//   public event by id. What a person does as a guest of someone else's event is not in it.
// - `luma-feed`: the person's own calendar feed, the iCal link under Settings → Calendar Syncing.
//   It lists the events they host and those they registered for (going, pending approval or on the
//   waitlist). The link is a secret: its `id` is the key, and connect adds it to each request.
import { defineService } from "connect/service";

export const service = defineService({
  api: { base_url: "https://public-api.luma.com" },
  auth: { in: "header", name: "x-luma-api-key", type: "api_key" },
  id: "luma",
  // Whose the key is: the calendar it belongs to, so two calendars are two accounts. An
  // organization's key has no calendar and is not taken: name one calendar's key.
  identity: {
    id: "calendar.id",
    name: "calendar.name",
    path: "/v1/api-keys/get-self",
  },
  name: "Luma",
});

export const feed = defineService({
  api: { base_url: "https://api2.luma.com" },
  // The link Luma shows is https://api2.luma.com/ics/get?entity=user&id=icssk-…; the key is the
  // `id` part. The feed has no who-am-I, so a link is taken untested.
  auth: { in: "query", name: "id", type: "api_key" },
  id: "luma-feed",
  name: "Luma calendar feed",
});
