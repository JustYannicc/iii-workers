// How Twitch signs people in and where its API lives: everything connect needs to offer
// "Connect Twitch". Connect's README explains each field.
import { defineService } from "connect/service";

/** Twitch's description as connect keeps it. */
export const twitch = {
  // Helix lives under /helix on this origin; every path a function sends starts with it. Every
  // Helix request also needs a Client-Id header equal to the OAuth app's client id, the app the
  // operator gives connect (connect::clients::set): connect sends it.
  api: {
    base_url: "https://api.twitch.tv",
    client_id_header: "Client-Id",
    // https://dev.twitch.tv/docs/api/guide/#twitch-rate-limits
    limits: {
      headers: [
        {
          every_seconds: 60,
          limit: "ratelimit-limit",
          name: "points",
          remaining: "ratelimit-remaining",
          resets: "ratelimit-reset",
          unit: "points",
        },
      ],
    },
  },
  auth: {
    // The endpoints are given, so nothing is discovered. Twitch lets no app register itself:
    // whoever runs the engine registers one in Twitch's developer console and gives it to
    // connect once.
    authorization_endpoint: "https://id.twitch.tv/oauth2/authorize",
    client: { type: "operator" },
    issuer: "https://id.twitch.tv",
    // A refresh token that is over gets 400 {"error":"Bad Request","message":"Invalid refresh token"}.
    // https://dev.twitch.tv/docs/authentication/refresh-tokens/
    renewal_refused: { field: "message", values: ["Invalid refresh token"] },
    // Enough for the functions here and nothing else. Adding one means every connected account
    // signs in again.
    scopes: [
      // Followed channels (GET /helix/channels/followed) and who of them is live
      // (GET /helix/streams/followed).
      "user:read:follows",
      // Whether the person pays for a channel (GET /helix/subscriptions/user).
      "user:read:subscriptions",
      // Writing in a channel's chat (POST /helix/chat/messages).
      "user:write:chat",
      // Clipping a live channel (POST /helix/clips).
      "clips:edit",
      // Who the person blocks, and blocking or unblocking (GET, PUT, DELETE /helix/users/blocks).
      "user:manage:blocked_users",
      // The colour of the person's name in chat (PUT /helix/chat/color).
      "user:manage:chat_color",
      // The emotes the person can use (GET /helix/chat/emotes/user).
      "user:read:emotes",
      // The bio on their profile (PUT /helix/users?description=).
      "user:edit",
    ],
    token_endpoint: "https://id.twitch.tv/oauth2/token",
    type: "oauth2",
  },
  // Where whoever runs the engine registers the app, for connect's Connections page.
  connecting: {
    app_from: {
      how: "Register Your Application: OAuth Redirect URLs the address shown here, Client Type Public. Then Manage, and its Client ID.",
      // A public app signs in with PKCE and has no secret.
      // https://dev.twitch.tv/docs/authentication/getting-tokens-oauth/
      // Its refresh tokens end after 30 days; each renewal hands out the next.
      // https://dev.twitch.tv/docs/authentication/refresh-tokens/
      no_secret: true,
      redirect_in: "Applications, then Manage, then its redirect URLs",
      url: "https://dev.twitch.tv/console/apps",
    },
  },
  id: "twitch",
  vendor_reads: ["twitch::channels::search", "twitch::videos::list"],
  vendor_sites: ["www.twitch.tv", "dashboard.twitch.tv"],
  // Twitch's token check needs no Client-Id, names the person, and is the check Twitch asks
  // every app to make; user_id is the id every Helix call about the person takes.
  identity: {
    id: "user_id",
    name: "login",
    url: "https://id.twitch.tv/oauth2/validate",
  },
  name: "Twitch",
} as const;

export const service = defineService(twitch);
