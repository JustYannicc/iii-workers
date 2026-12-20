// How PlanetScale signs people in and where its API lives: everything connect needs to offer
// "Connect PlanetScale". The functions in this worker only ever name the service and an account.
import { defineService } from "connect/service";

// Connect requires all of these reads. Keep password management and branch writes optional.
const scopes = [
  "read_user",
  "read_organizations",
  "read_organization",
  "read_databases",
  "organization:read_branches",
  "organization:read_backups",
] as const;

export const planetscale = defineService({
  api: {
    base_url: "https://api.planetscale.com",
    // A role's or password's plain-text secret and connection strings are credentials; none of
    // them ever reaches a function, whichever answer carries them.
    withhold: ["password", "plain_text", "connection_strings", "database_url"],
  },
  auth: {
    // Connect prefers a configured operator app. Otherwise it requests a public client.
    client: { type: "dynamic" },
    issuer: "https://api.planetscale.com",
    // Treated as replaced at every renewal, so a renewed refresh token is always kept. Access
    // tokens last 30 days, so this is about one write a month per account.
    rotating_refresh_tokens: true,
    scopes,
    type: "oauth2",
  },
  connecting: {
    app_from: {
      how: `Optional. In organization Settings → OAuth applications, create an app. Use Connect's callback on the app's domain. Allow ${scopes.join(", ")}.`,
      url: "https://planetscale.com/docs/api/reference/oauth",
    },
  },
  id: "planetscale",
  identity: { id: "id", name: "email", path: "/v1/user" },
  name: "PlanetScale",
});
