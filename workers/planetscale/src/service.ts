// How PlanetScale signs people in and where its API lives: everything connect needs to offer
// "Connect PlanetScale". The functions in this worker only ever name the service and an account.
import { defineService } from "connect/service";

// What this worker cannot do without.
const scopes = [
  "read_user",
  "read_organizations",
  "read_organization",
  "read_databases",
  "organization:read_branches",
  "organization:read_backups",
] as const;

// Everything else on PlanetScale's list of scopes for apps, for every database of the organization
// (https://planetscale.com/docs/api/reference/oauth-access-scopes). An app that registers itself
// gets passwords, new databases, deploy requests to read and invoices, but neither branch writes
// nor opening and deploying deploy requests: PlanetScale gives those to an app made in the
// organization's settings.
const moreScopes = [
  "write_user",
  "organization:write_organization",
  "organization:delete_organization",
  "organization:read_invoices",
  "organization:create_databases",
  "organization:write_databases",
  "organization:delete_databases",
  "organization:write_members",
  "organization:read_members",
  "organization:delete_members",
  "organization:write_branches",
  "organization:delete_branches",
  "organization:promote_branches",
  "organization:delete_production_branches",
  "organization:manage_production_branch_passwords",
  "organization:write_deploy_requests",
  "organization:read_deploy_requests",
  "organization:deploy_deploy_requests",
  "organization:approve_deploy_requests",
  "organization:write_comments",
  "organization:read_comments",
  "organization:manage_passwords",
  "organization:write_backups",
  "organization:delete_backups",
  "organization:delete_production_branch_backups",
  "organization:restore_backups",
  "organization:restore_production_branch_backups",
  "organization:write_insights_agents",
] as const;

export const planetscale = defineService({
  api: {
    base_url: "https://api.planetscale.com",
    limits: { headers: [], published: "allows 600 requests a minute" },
    // A role's or password's plain-text secret and connection strings are credentials; none of
    // them ever reaches a function, whichever answer carries them.
    withhold: ["password", "plain_text", "connection_strings", "database_url"],
  },
  auth: {
    // Connect prefers a configured operator app. Otherwise it requests a public client.
    client: { type: "dynamic" },
    issuer: "https://api.planetscale.com",
    // Treated as replaced at every renewal, so a renewed refresh token is always kept. Access
    // tokens last 30 days, and connect renews one that rested a week, so this is about one write a week per account.
    rotating_refresh_tokens: true,
    more_scopes: moreScopes,
    scopes,
    type: "oauth2",
  },
  connecting: {
    app_from: {
      how: "Optional, for creating and deleting branches and for deploy requests: in organization Settings → OAuth applications, create an app. Redirect URI: the address shown here. Domain: the same address up to the first slash after the host. Tick every user and organization scope.",
      redirect_in:
        "organization Settings, then OAuth applications, then its redirect URI",
      url: "https://planetscale.com/docs/api/reference/oauth",
    },
  },
  id: "planetscale",
  vendor_reads: [
    "planetscale::organizations::list",
    "planetscale::databases::list",
    "planetscale::branches::list",
  ],
  vendor_sites: ["app.planetscale.com"],
  identity: { id: "id", name: "email", path: "/v1/user" },
  name: "PlanetScale",
});
