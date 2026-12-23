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

// Everything else PlanetScale lets a person do, for every database of the organization
// (https://api.planetscale.com/.well-known/oauth-authorization-server). An app that registers
// itself gets passwords, new databases and further reads, but neither branch writes nor deploy
// requests: PlanetScale gives those to an app made in the organization's settings.
const moreScopes = [
  "write_user",
  "organization:approve_deploy_requests",
  "organization:create_branch_keyspaces",
  "organization:create_databases",
  "organization:create_production_branch_keyspaces",
  "organization:delete_backups",
  "organization:delete_branch_keyspaces",
  "organization:delete_branches",
  "organization:delete_databases",
  "organization:delete_members",
  "organization:delete_organization",
  "organization:delete_production_branch_backups",
  "organization:delete_production_branch_keyspaces",
  "organization:delete_production_branches",
  "organization:delete_teams",
  "organization:deploy_deploy_requests",
  "organization:manage_branch_topologies",
  "organization:manage_event_subscriptions",
  "organization:manage_insights_agent_suggestions",
  "organization:manage_organization_event_subscriptions",
  "organization:manage_passwords",
  "organization:manage_production_branch_passwords",
  "organization:manage_production_branch_topologies",
  "organization:manage_production_read_only_passwords",
  "organization:manage_read_only_passwords",
  "organization:manage_sso",
  "organization:promote_branches",
  "organization:read_audit_logs",
  "organization:read_auth_attempts",
  "organization:read_comments",
  "organization:read_deploy_requests",
  "organization:read_insights",
  "organization:read_invoices",
  "organization:read_live_connections",
  "organization:read_members",
  "organization:read_payment_method",
  "organization:read_production_live_connections",
  "organization:read_workflows",
  "organization:restore_backups",
  "organization:restore_production_branch_backups",
  "organization:write_backups",
  "organization:write_billing_email",
  "organization:write_branch_vschemas",
  "organization:write_branches",
  "organization:write_comments",
  "organization:write_databases",
  "organization:write_deploy_requests",
  "organization:write_insights_agents",
  "organization:write_members",
  "organization:write_organization",
  "organization:write_payment_method",
  "organization:write_production_branch_vschemas",
  "organization:write_teams",
  "organization:write_workflows",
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
    more_scopes: moreScopes,
    scopes,
    type: "oauth2",
  },
  connecting: {
    app_from: {
      how: "Optional, for creating and deleting branches and for deploy requests: in organization Settings → OAuth applications, create an app with Connect's callback on the app's domain, and tick every user and organization scope.",
      url: "https://planetscale.com/docs/api/reference/oauth",
    },
  },
  id: "planetscale",
  identity: { id: "id", name: "email", path: "/v1/user" },
  name: "PlanetScale",
});
