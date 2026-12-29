// What oauth-client-functions.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const oauthClientsPhrases = {
  "oauth-clients.unknown":
    "{{suite}} has no OAuth client with that ref: connect::clients::list names them",
  "oauth-clients.name-taken":
    "{{suite}} already has an OAuth client with that name: give it another",
  "oauth-clients.id-taken":
    "{{suite}} already has an OAuth client with that client id where it signs in: change that one instead",
  "oauth-clients.id-bound-one":
    "{{count}} account signed in with this client and renews with it, so its client id cannot change: add a new client with the new id instead, and sign that account in again with it",
  "oauth-clients.id-bound":
    "{{count}} accounts signed in with this client and renew with it, so its client id cannot change: add a new client with the new id instead, and sign those accounts in again with it",
  "oauth-clients.remove-bound-one":
    "{{count}} account signed in with this client and renews with it, so it cannot be removed: sign that account in again with another client, or remove it, first",
  "oauth-clients.remove-bound":
    "{{count}} accounts signed in with this client and renew with it, so it cannot be removed: sign them in again with another client, or remove them, first",
  "oauth-clients.secret-required":
    "{{suite}} requires a client secret. Enter it with the client ID.",
  "oauth-clients.secret-shared":
    "that client secret is another OAuth client's of {{suite}}: each client keeps its own",
  "oauth-clients.no-agents":
    "{{suite}} takes no client for agents here, so nothing was changed",
  "oauth-clients.agents-bound":
    "agents use an account through this client, so its client id cannot change: turn {{suite}}'s tools for agents off on every such account first",
  "oauth-clients.agents-remove-bound":
    "agents use an account through this client, so it cannot be removed: turn {{suite}}'s tools for agents off on every such account first",
  "oauth-clients.nothing": "nothing to change was given",
  "oauth-clients.raced":
    "{{suite}}'s OAuth clients kept changing meanwhile, so nothing was changed. Try again.",
  "oauth-clients.not-changed":
    "{{suite}}'s OAuth clients could not be changed, so nothing was. Try again in a moment.",
} as const satisfies Phrases<"oauth-clients">;
