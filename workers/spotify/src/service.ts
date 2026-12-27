// How Spotify signs people in and where its Web API lives: everything connect needs to offer
// "Connect Spotify". Connect's README explains each field.
import { defineService, SignInRequired } from "connect/service";
import { Effect } from "effect";

/** Spotify's description as connect keeps it. */
export const spotify = {
  api: { base_url: "https://api.spotify.com", limits: "none" },
  auth: {
    // Spotify lets no app register itself: whoever runs the engine creates one in Spotify's
    // developer dashboard and gives it to connect once (connect::clients::set).
    client: { type: "operator" },
    // Spotify publishes its endpoints (RFC 8414) and takes the client secret in the body.
    issuer: "https://accounts.spotify.com",
    // With more_scopes, everything Spotify gives a personal app over its Web API, so an account can
    // do what its person can. Left out: user-read-email, which such an app never receives, and the scopes of
    // Spotify's players and partners. Adding one later means every connected account signs in again. Spotify returns the refresh token it keeps, or a new one now and then;
    // connect saves whichever comes back.
    scopes: [
      // Who signed in (GET /v1/me).
      "user-read-private",
      // The person's playlists, their own and those they follow or collaborate on.
      "playlist-read-private",
      "playlist-read-collaborative",
      // Creating playlists, changing their items, removing them from the library.
      "playlist-modify-public",
      "playlist-modify-private",
      // The library and the artists the person follows. Spotify's API description asks for both
      // changes to remove anything from the library (DELETE /v1/me/library), a playlist included.
      "user-library-modify",
      "user-follow-modify",
      // Devices, what plays, the queue; and changing any of it (Premium only, Spotify's rule).
      "user-read-playback-state",
      "user-read-currently-playing",
      "user-modify-playback-state",
    ],
    // The rest of it, which an account from before they were asked for gets when it signs in again:
    // a playlist's cover, reading the library and the artists followed, what the person listened
    // to, and where they stopped in an episode.
    more_scopes: [
      "ugc-image-upload",
      "user-library-read",
      "user-follow-read",
      "user-top-read",
      "user-read-recently-played",
      "user-read-playback-position",
    ],
    type: "oauth2",
  },
  // Where whoever runs the engine registers the app, for the Connections page.
  // It starts with what Spotify's Developer Policy (section III, https://developer.spotify.com/policy)
  // does not allow, since this is the one text everybody setting Spotify up reads.
  connecting: {
    app_from: {
      how: "Spotify does not let AI models or agents read its content, so connect it only for your own use by hand. Create a Web API app and add the redirect address shown here. The app owner needs Spotify Premium. In User Management, add up to five other people by full name and exact Spotify email address.",
      redirect_in:
        "Basic Information, then Edit next to App details, then Redirect URIs",
      url: "https://developer.spotify.com/dashboard",
    },
  },
  id: "spotify",
  // Spotify ends every sign-in 180 days after the person allowed it, renewed or not:
  // https://developer.spotify.com/documentation/web-api/tutorials/refreshing-tokens
  lasts: { days: 180 },
  vendor_reads: [
    "spotify::catalog::search",
    "spotify::playlists::list",
    "spotify::playback::get",
  ],
  vendor_sites: ["open.spotify.com"],
  // Spotify's user id names the person; display_name may be null, and connect then shows the id.
  // Spotify's API description marks the email address deprecated, so it is not asked for.
  identity: { id: "id", name: "display_name", path: "/v1/me" },
  name: "Spotify",
} as const;

export const service = defineService(spotify);

/** What a function that needs one of more_scopes says of it. */
export const LATER_RIGHT =
  "An account connected before this right was asked for has to sign in again: SignInRequired carries the link.";

/** A right connect asks Spotify for beside those every account has. */
type LaterScope = (typeof spotify.auth.more_scopes)[number];

/**
 * Fails before asking Spotify when the account's sign-in lacks a right from more_scopes: Spotify
 * would only say it does not allow this, and signing in again is what gives it.
 */
export const requireScope = Effect.fnUntraced(function* requireScope(
  named: string | undefined,
  ...needed: readonly LaterScope[]
) {
  const { account, scopes, sign_in_url } = yield* service.find(named);
  const missing = needed.filter((scope) => !scopes.includes(scope));
  if (missing.length > 0) {
    return yield* new SignInRequired({
      account,
      reason: `the sign-in did not grant ${missing.join(" and ")}, which this needs; signing in again asks for it.`,
      service: service.id,
      sign_in_url,
    });
  }
});
