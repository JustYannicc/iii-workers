// How Todoist signs people in and where its API lives. This is everything connect needs to offer
// "Connect Todoist"; the functions in this worker only ever name the service and an account.
import type { Service } from "signalbox-connect/contracts";

export const SERVICE = "todoist";

export const todoist: Service = {
  api: {
    base_url: "https://api.todoist.com",
    // Todoist's profile carries the person's permanent API token; it is never passed on.
    withhold: ["token", "device_token"],
  },
  auth: {
    // Todoist lets an app register itself, so nobody has to create an OAuth app first.
    client: { type: "dynamic" },
    issuer: "https://todoist.com",
    // Each renewal replaces the refresh token, and a spent one used again a minute later makes
    // Todoist revoke every token the person gave the app.
    rotating_refresh_tokens: true,
    // Enough to read, write and delete tasks and comments. Adding a scope later means every
    // connected account signs in again.
    scopes: ["data:read_write", "data:delete"],
    type: "oauth2",
  },
  id: SERVICE,
  identity: { id: "id", name: "email", path: "/api/v1/user" },
  name: "Todoist",
};
