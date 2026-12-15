// What client-secrets.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const clientSecretsPhrases = {
  "client-secrets.kept-for-else":
    "the secret named was kept for something else; give the client secret again",
  "client-secrets.is-key": "the secret named is a key, not a client secret",
  "client-secrets.use-field":
    "give the client secret in its field on the Connections page, which keeps it under the suite's own name",
} as const satisfies Phrases<"client-secrets">;
