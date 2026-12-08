// How PlanetScale signs people in and where its API lives: everything connect needs to offer
// "Connect PlanetScale". The functions in this worker only ever name the service and an account.
import { defineService } from "signalbox-connect/service";

export const planetscale = defineService({
  api: {
    base_url: "https://api.planetscale.com",
    // A role's or password's plain-text secret and connection strings are credentials; none of
    // them ever reaches a function, whichever answer carries them.
    withhold: ["password", "plain_text", "connection_strings", "database_url"],
  },
  auth: {
    // PlanetScale lets an app register itself (RFC 7591), so nobody has to create an OAuth app.
    // A self-registered app is granted PlanetScale's own default set, which holds every read below
    // and password management, but not writing or deleting branches. An app the operator gives
    // connect (`connect::clients::set`) is used instead when there is one.
    client: { type: "dynamic" },
    issuer: "https://api.planetscale.com",
    // Treated as replaced at every renewal, so a renewed refresh token is always kept. Access
    // tokens last 30 days, so this is about one write a month per account.
    rotating_refresh_tokens: true,
    // Only reads, all inside the set a self-registered app is granted, so that signing in either
    // way turns the service on. Adding one later means every connected account signs in again.
    // What some functions need beyond these is not asked for, and those functions fail with
    // PlanetScale's 403 on an account that lacks it: roles need a password scope (`manage_passwords`,
    // which can also create and delete passwords, so it is not required for everything else),
    // deploy requests `read_deploy_requests`, and the branch writes `organization:write_branches`
    // and `organization:delete_branches`, which only an operator's app can grant.
    scopes: [
      "read_user",
      "read_organizations",
      "read_organization",
      "read_databases",
      "organization:read_branches",
      "organization:read_backups",
    ],
    type: "oauth2",
  },
  id: "planetscale",
  identity: { id: "id", name: "email", path: "/v1/user" },
  name: "PlanetScale",
});
