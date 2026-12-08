// How Slack signs a person in and where its API lives: everything connect needs to offer
// "Connect Slack". Connect's README explains each field.
//
// The token is the person's own (a user token, xoxp-), not a bot's: every call acts as them, in
// every channel they can see, and nowhere else.
import { Effect, Predicate, Schema } from "effect";
import { EvlogLogger } from "iii-effect";
import { defineService } from "signalbox-connect/service";
import type { ServiceCall } from "signalbox-connect/service";

// What the scopes are for. Adding one later means every connected account signs in again, so
// this is what the functions need and nothing more.
const SCOPES = [
  // conversations::list and get: channels, private channels, direct and group messages.
  "channels:read",
  "groups:read",
  "im:read",
  "mpim:read",
  // messages::list and replies: their history.
  "channels:history",
  "groups:history",
  "im:history",
  "mpim:history",
  // messages::search.
  "search:read",
  // messages::post.
  "chat:write",
  // reactions::add.
  "reactions:write",
  // users::get, list and find (find looks people up by email address).
  "users:read",
  "users:read.email",
];

// Slack differs from plain OAuth in three ways, and connect says each with a field of its own
// (connect's README, "Adding a service"). A connect without these fields drops them, and Slack's
// token answer then cannot be read: a sign-in fails at the last step until connect has them.
const userToken = {
  // The person's scopes go out as user_scope; scope would ask for a bot.
  scope_param: "user_scope",
  // The person's token comes back under authed_user, with token_type "user".
  token_path: "authed_user",
} as const;
const refusedToken = {
  // Slack answers a dead token with 200 and ok: false; these make connect treat it as a 401, so
  // it renews the token, or asks the person to sign in again.
  token_refused: {
    field: "error",
    values: [
      "invalid_auth",
      "token_revoked",
      "token_expired",
      "account_inactive",
    ],
  },
} as const;

export const service = defineService({
  api: {
    // The only origin the account's token is ever sent to.
    base_url: "https://slack.com",
    ...refusedToken,
  },
  auth: {
    ...userToken,
    authorization_endpoint: "https://slack.com/oauth/v2/authorize",
    // An app whoever runs the engine registers at api.slack.com once (README, Connect an account).
    client: { type: "operator" },
    issuer: "https://slack.com",
    scope_separator: ",",
    scopes: SCOPES,
    token_endpoint: "https://slack.com/api/oauth.v2.access",
    type: "oauth2",
  },
  id: "slack-user",
  // auth.test says who the token is: one account is one person in one workspace, shown by their
  // handle. In an Enterprise organization a person keeps one user_id across its workspaces, so
  // connect takes only one of them per person.
  identity: { id: "user_id", name: "user", path: "/api/auth.test" },
  name: "Slack",
});

/** Slack answered 200 with ok: false: it did not do what was asked, and says why. */
export class SlackRefused extends Schema.TaggedError<SlackRefused>()(
  "SlackRefused",
  {
    error: Schema.String.annotate({
      description:
        "Slack's error code, such as channel_not_found, not_in_channel or missing_scope.",
    }),
    method: Schema.String.annotate({
      description: "The Web API method, such as chat.postMessage.",
    }),
    needed: Schema.optionalKey(
      Schema.String.annotate({
        description: "For missing_scope: the scope the account lacks.",
      })
    ),
  }
) {
  override get message() {
    return `Slack refused ${this.method}: ${this.error}${this.needed === undefined ? "" : ` (needs ${this.needed})`}`;
  }
}

/** Put what a call is about on its wide event, under slack, before it runs. */
export const note = (fields: Readonly<Record<string, unknown>>) =>
  Effect.flatMap(EvlogLogger, (log) =>
    Effect.sync(() => {
      log.set({ slack: fields });
    })
  );

/** What any function of this worker can fail with. The first two say what a person has to do. */
export const Failure = Schema.Union([service.Failure, SlackRefused]);

const field = (body: unknown, name: string): string | undefined => {
  const value = Predicate.hasProperty(body, name) ? body[name] : undefined;
  return typeof value === "string" ? value : undefined;
};

const refusal = (method: string, body: unknown) => {
  const needed = field(body, "needed");
  return new SlackRefused({
    error: field(body, "error") ?? "no error given",
    method,
    ...(needed === undefined ? {} : { needed }),
  });
};

/**
 * One Web API method as the account. Reads go as GET with their arguments in the query, writes as
 * POST with a JSON body. An answer with ok: false is `SlackRefused`; anything else is decoded with
 * `schema`, and fields it does not name are dropped.
 */
export const ask = <A>(
  method: string,
  request: Omit<ServiceCall, "path">,
  schema: Schema.Codec<A, unknown>
) =>
  service.send({ ...request, path: `/api/${method}` }).pipe(
    Effect.flatMap((body) =>
      Predicate.hasProperty(body, "ok") && body.ok === false
        ? Effect.fail(refusal(method, body))
        : Effect.succeed(body)
    ),
    service.as(schema)
  );
