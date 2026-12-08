// How Zendesk signs people in and where its API lives: everything connect needs to offer "Connect
// Zendesk". Every Zendesk account has its own subdomain (acme.zendesk.com), so the address is the
// account's: connect asks for the subdomain when the person connects and fills it in for {site}.
// Connect's README explains each field.
import { defineService } from "signalbox-connect/service";

// The account's own address. The only origin its token is ever sent to.
const SITE = "https://{site}.zendesk.com";

export const service = defineService({
  api: {
    base_url: SITE,
    // Zendesk hands out credentials of its own in some answers: an OAuth client's secret, a
    // webhook's signing secret, a new token. Connect blanks these fields in every answer, so
    // zendesk::api::* cannot carry one to a caller. (Not `token`: an upload's token is not one.)
    withhold: ["secret", "full_token", "refresh_token"],
  },
  auth: {
    // Zendesk has no OAuth discovery and lets no app register itself: an admin of the Zendesk
    // account creates an OAuth client in Admin Center, and the operator gives it to connect for
    // that subdomain (connect::clients::set with site). A global client from Zendesk's Marketplace
    // works at every subdomain; it is still given once per site.
    authorization_endpoint: `${SITE}/oauth/authorizations/new`,
    client: { type: "operator" },
    issuer: SITE,
    // Each renewal returns a new refresh token and ends the old one.
    rotating_refresh_tokens: true,
    // Everything the person's own role allows them in Zendesk Support, and no more: Zendesk
    // still applies the agent's role and the plan's limits to every request. Not `impersonate`,
    // which would let the token act as other users.
    scopes: ["read", "write"],
    token_endpoint: `${SITE}/oauth/tokens`,
    type: "oauth2",
  },
  id: "zendesk",
  // Who signed in: Zendesk's numeric user id, named by their email address.
  identity: {
    id: "user.id",
    name: "user.email",
    path: "/api/v2/users/me.json",
  },
  name: "Zendesk",
  site: {
    example: "your-company",
    kind: "label",
    name: "Your Zendesk subdomain",
  },
});
