// How Zendesk signs people in and where its API lives: everything connect needs to offer "Connect
// Zendesk". Every Zendesk account has its own subdomain (acme.zendesk.com), so the address is the
// account's: connect asks for the subdomain when the person connects and fills it in for {site}.
// Connect's README explains each field.
import { defineService } from "connect/service";

// Fields withheld from the answers of these endpoints only: the collection (`/x.json`) and every
// path under it (`/x`, `/x/7.json`).
const atEndpoints = (paths: readonly string[], fields: readonly string[]) =>
  paths.flatMap((path) => [
    { fields, path },
    { fields, path: `${path}.json` },
  ]);

// The account's own address. The only origin its token is ever sent to.
const SITE = "https://{site}.zendesk.com";

export const service = defineService({
  api: {
    base_url: SITE,
    // A comment's file, whose address ends in a slash or does not (conversation.ts).
    files: [
      { method: "GET", path: "/attachments/token/{token}" },
      { method: "GET", path: "/attachments/token/{token}/" },
    ],
    // https://developer.zendesk.com/api-reference/introduction/rate-limits/
    limits: {
      headers: [
        {
          every_seconds: 60,
          limit: "x-rate-limit",
          name: "requests",
          remaining: "x-rate-limit-remaining",
        },
      ],
    },
    // When Zendesk answered, by its own clock: the ticket event goes by it (zendesk-time.ts).
    pass_headers: ["date"],
    // Zendesk puts credentials in some answers: OAuth client secrets, signing secrets, OAuth and
    // API tokens, a target's password or token, a webhook's authentication. Connect blanks these
    // fields, so no function can pass one on. Names that are only ever a credential are blanked
    // everywhere; `token`, `password` and `data` only where Zendesk uses them for one (an
    // upload's `token` elsewhere is not a credential). Paths are listed with and without `.json`.
    withhold: [
      "secret",
      "full_token",
      "refresh_token",
      "access_token",
      "authenticity_token",
      "client_secret",
      "shared_secret",
      "private_key",
      ...atEndpoints(["/api/v2/api_tokens", "/api/v2/oauth/tokens"], ["token"]),
      ...atEndpoints(["/api/v2/targets"], ["token", "password", "api_token"]),
      ...atEndpoints(["/api/v2/target_failures"], ["raw_request"]),
      ...atEndpoints(["/api/v2/webhooks"], ["data"]),
    ],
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
  // Where whoever runs the engine registers the app and where an account's subdomain is found,
  // for connect's Connections page.
  connecting: {
    plans_url: "https://www.zendesk.com/pricing/",
    app_from: {
      how: "In Admin Center: Apps and integrations, then APIs, then OAuth clients, Add OAuth client, with the address shown here among its redirect URLs, and kind Confidential.",
      redirect_in:
        "Apps and integrations, then APIs, then OAuth clients, then Redirect URLs",
      url: "https://support.zendesk.com/hc/en-us/articles/4408845965210",
    },
    site_from: {
      how: "The part of your Zendesk address before .zendesk.com.",
    },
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
