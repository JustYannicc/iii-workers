import { defineService, given, SignInRequired } from "connect/service";
// How Trello signs people in and where its API lives: everything connect needs to offer
// "Connect Trello". The functions in this worker only ever name the service and an account.
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";

/** Put what a call is about on its wide event, beside the account and status the kit adds. */
export const note = (
  fields: Readonly<Record<string, string | number | undefined>>
) =>
  Effect.gen(function* noteOnEvent() {
    const log = yield* EvlogLogger;
    log.set({ trello: given(fields) });
  });

export const service = defineService({
  // Bearer tokens from Trello's OAuth 2.0 are taken here as well as at trello.com/1.
  api: {
    base_url: "https://api.trello.com",
    // When Trello answered, by its own clock: what the event goes on from (trello-time.ts).
    pass_headers: ["date"],
    // The account's own sign-in. The app's key has a wider limit, shared by every account.
    // https://developer.atlassian.com/cloud/trello/guides/rest-api/rate-limits/
    limits: {
      headers: [
        {
          every_seconds: 10,
          limit: "x-rate-limit-api-token-max",
          name: "requests",
          remaining: "x-rate-limit-api-token-remaining",
        },
      ],
    },
  },
  auth: {
    // Trello's sign-in runs on Atlassian's authorization server, but with a client of its own,
    // made on the "OAuth 2.0" tab of an app at trello.com/apps/admin, and scopes that are
    // Trello's alone. It is not part of an Atlassian suite: no audience, no site, and a different
    // client, so one consent cannot cover Trello and Jira.
    authorization_params: { prompt: "consent" },
    // Atlassian lets no app register itself, so whoever runs the engine sets one up once.
    client: { type: "operator" },
    issuer: "https://auth.atlassian.com",
    // Each renewal returns a new refresh token, and the old one may not be used again; an unused
    // one expires after 90 days.
    rotating_refresh_tokens: true,
    // What the first version asked for, so an account connected with it still counts as connected.
    // offline_access is what makes Atlassian hand out a refresh token at all.
    scopes: [
      "read:member:trello",
      "read:board:trello",
      "write:board:trello",
      "offline_access",
    ],
    // Everything else Trello offers a person outside its Enterprise plan. An account gets them
    // when it signs in again; Trello refuses a sign-in that asks for one its app has not ticked.
    more_scopes: [
      "write:member:trello",
      "write:board:membership:trello",
      "read:organization:trello",
      "write:organization:trello",
      "write:organization:membership:trello",
    ],
    type: "oauth2",
  },
  // Where whoever runs the engine registers the app, for connect's Connections page.
  connecting: {
    app_from: {
      // A public client signs in with PKCE and has no secret, for the code as for every renewal.
      // https://developer.atlassian.com/cloud/trello/guides/rest-api/oauth-2-client-configuration/
      no_secret: true,
      how: "Open or create an app, then its OAuth 2.0 tab: make the client public, add the address shown here as a callback, and tick every scope for boards, workspaces and members, read and write.",
      redirect_in: "OAuth 2.0 tab, then the callback URLs",
      url: "https://trello.com/apps/admin",
    },
  },
  id: "trello",
  vendor_reads: [
    "trello::boards::list",
    "trello::lists::list",
    "trello::cards::list",
  ],
  vendor_sites: ["trello.com"],
  identity: {
    email: "email",
    id: "id",
    name: "username",
    path: "/1/members/me",
  },
  name: "Trello",
});

/** A right connect asks Trello for beside those every account has. */
type LaterScope = "read:organization:trello" | "write:board:membership:trello";

/**
 * Fails before asking Trello when the account's sign-in lacks a right from more_scopes: only
 * signing in again gives it.
 */
export const requireScope = Effect.fnUntraced(function* requireScope(
  named: string | undefined,
  scope: LaterScope
) {
  const { account, scopes, sign_in_url } = yield* service.find(named);
  if (!scopes.includes(scope)) {
    return yield* new SignInRequired({
      account,
      reason: `the sign-in did not grant ${scope}, which this needs; signing in again asks for it.`,
      service: service.id,
      sign_in_url,
    });
  }
});
