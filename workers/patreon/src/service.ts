// How Patreon signs people in and where its API lives: everything connect needs to offer
// "Connect Patreon". Connect's README explains each field; https://docs.patreon.com is the source.
import { defineService } from "connect/service";

/** Patreon's description as connect keeps it. */
export const patreon = {
  // API v2 lives under www.patreon.com/api/oauth2/v2.
  api: {
    base_url: "https://www.patreon.com",
    limits: { headers: [], published: "allows 100 requests a minute" },
  },
  auth: {
    // Patreon publishes no discovery document and lets no app register itself: whoever runs the
    // engine registers one client at patreon.com/portal/registration/register-clients and gives it
    // to connect once (connect::clients::set).
    authorization_endpoint: "https://www.patreon.com/oauth2/authorize",
    // Patreon's docs do not mention PKCE, so its sign-in opens in a new tab, never in iii's browser
    // (docs.patreon.com).
    checks_pkce: false,
    client: { type: "operator" },
    issuer: "https://www.patreon.com",
    // A patron's view and nothing more. Adding a scope later means every connected account signs
    // in again.
    scopes: [
      // Who signed in (GET /api/oauth2/v2/identity).
      "identity",
      // Every membership of theirs, to every creator, not only to the app owner's campaign.
      "identity.memberships",
      // The campaigns of those memberships: name, page, picture, currency. Patreon's docs: the
      // identity includes the campaigns a person is a member of "provided you have the campaigns
      // and identity.memberships scopes".
      "campaigns",
    ],
    // Patreon's token answer calls its refresh token single use: each renewal hands out a new one.
    rotating_refresh_tokens: true,
    token_endpoint: "https://www.patreon.com/api/oauth2/token",
    type: "oauth2",
  },
  // Where whoever runs the engine registers the app, for connect's Connections page.
  connecting: {
    app_from: {
      how: "Create Client, with the address shown here among its Redirect URIs; its client ID and secret show under the client once made.",
      url: "https://www.patreon.com/portal/registration/register-clients",
    },
  },
  id: "patreon",
  vendor_reads: ["patreon::memberships::list"],
  vendor_sites: ["www.patreon.com"],
  // API v2 sends no attribute unless asked, so the name is asked for. It may be empty for a
  // person who hides it; connect then shows the id.
  identity: {
    id: "data.id",
    name: "data.attributes.full_name",
    path: "/api/oauth2/v2/identity?fields%5Buser%5D=full_name",
  },
  name: "Patreon",
} as const;

export const service = defineService(patreon);
