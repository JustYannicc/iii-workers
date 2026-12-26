// How Todoist signs people in and where its API lives. This is everything connect needs to offer
// "Connect Todoist"; the functions in this worker only ever name the service and an account.
import { defineService } from "connect/service";

export const todoist = defineService({
  api: {
    base_url: "https://api.todoist.com",
    limits: {
      headers: [],
      published: "allows 1,000 partial and 100 full syncs in 15 minutes",
    },
    // Todoist's profile carries the person's permanent API token, and an address for live updates
    // with a token of its own in it; neither is ever passed on.
    withhold: ["token", "device_token", "websocket_url"],
  },
  auth: {
    // Todoist lets an app register itself, so nobody has to create an OAuth app first.
    client: { type: "dynamic" },
    issuer: "https://todoist.com",
    // Each renewal replaces the refresh token, and a spent one used again a minute later makes
    // Todoist revoke every token the person gave the app.
    rotating_refresh_tokens: true,
    // Everything Todoist documents for an app that registers itself. Adding a scope later means
    // every connected account signs in again.
    more_scopes: ["project:delete", "backups:read"],
    scopes: ["data:read_write", "data:delete"],
    type: "oauth2",
  },
  id: "todoist",
  vendor_reads: [
    "todoist::tasks::list",
    "todoist::tasks::get",
    "todoist::projects::list",
  ],
  vendor_sites: ["app.todoist.com"],
  identity: { id: "id", name: "email", path: "/api/v1/user" },
  name: "Todoist",
});
