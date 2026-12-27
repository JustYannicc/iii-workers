import { defineService } from "connect/service";
// How Miro signs people in and where its API lives: everything connect needs to offer
// "Connect Miro". Connect's README explains each field.
import { Schema } from "effect";

export const service = defineService({
  api: {
    // The only origin the account's token is ever sent to.
    base_url: "https://api.miro.com",
    // Miro counts credits, of which a call costs 50 to 2,000.
    // https://developers.miro.com/reference/rate-limiting
    limits: {
      headers: [
        {
          every_seconds: 60,
          limit: "x-ratelimit-limit",
          name: "credits",
          remaining: "x-ratelimit-remaining",
          resets: "x-ratelimit-reset",
          unit: "credits",
        },
      ],
    },
  },
  auth: {
    // Miro publishes no OAuth metadata and registers no apps by itself: whoever runs the engine
    // creates a Miro app once and gives it to connect (connect::clients::set).
    authorization_endpoint: "https://miro.com/oauth/authorize",
    // Miro's OAuth guide does not mention PKCE, so its sign-in opens in a new tab, never in iii's
    // browser (developers.miro.com/docs/getting-started-with-oauth).
    checks_pkce: false,
    client: { type: "operator" },
    issuer: "https://miro.com",
    // With expiring tokens turned on for the app, each renewal hands out a new refresh token and
    // spends the old one. Without, there is no refresh token and the access token lasts.
    rotating_refresh_tokens: true,
    // Reading boards and putting notes on them. Adding a scope later means every connected
    // account signs in again.
    scopes: ["boards:read", "boards:write"],
    token_endpoint: "https://api.miro.com/v1/oauth/token",
    type: "oauth2",
  },
  // Where whoever runs the engine registers the app, for connect's Connections page.
  connecting: {
    plans_url: "https://miro.com/pricing/",
    app_from: {
      how: "Create new app for your team, then set the redirect URI for OAuth 2.0 to the address shown here, tick boards:read and boards:write, which cover everything on your boards, and install the app to the team.",
      redirect_in: "Redirect URI for OAuth2.0",
      url: "https://miro.com/app/settings/user-profile/apps",
    },
  },
  id: "miro",
  vendor_reads: [
    "miro::boards::list",
    "miro::boards::get",
    "miro::items::list",
  ],
  vendor_sites: ["miro.com/app"],
  // Says whose a token is; it needs no scope of its own.
  identity: { id: "user.id", name: "user.name", path: "/v1/oauth-token" },
  name: "Miro",
});

/**
 * A board's id, as in its link: miro.com/app/board/<id>/. Board ids end in `=`, so the kit's `Id`
 * is too narrow; nothing here can step out of the path, and each id is encoded before it is sent.
 */
export const BoardId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_=+-]+$/u)
).annotate({
  description:
    "The board's id, the part after /board/ in its link, such as uXjVOD6Lu8c=.",
});

/** An item's id: digits. */
export const ItemId = Schema.String.check(
  Schema.isPattern(/^[0-9]+$/u)
).annotate({ description: "The item's id, as miro::items::list gives it." });
