// What oauth.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const oauthPhrases = {
  "oauth.coded": "{{code}}: {{reason}}",
  "oauth.token-endpoint-answered":
    "the token endpoint answered HTTP {{status}}",
  "oauth.not-finished": "the sign-in could not be finished ({{code}})",
  "oauth.not-finished-status":
    "the sign-in could not be finished ({{code}}, {{answer}})",
  "oauth.secret-is-sign-in": "{{suite}}'s client secret cannot be a sign-in",
  "oauth.secret-not-kept-here":
    "{{suite}}'s client secret was not kept for this app at this address. Give the app's client secret again on the Connections page.",
  "oauth.store-silent": "the secret store did not answer",
  "oauth.secret-missing":
    "{{suite}}'s client secret is not in the secret store under the name it was given",
  "oauth.client-gone":
    "the OAuth client this was started or signed in with is no longer set for {{suite}}",
  "oauth.no-authorization-endpoint":
    "{{service}} publishes no authorization endpoint",
} as const satisfies Phrases<"oauth">;
