// What auth-token.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const authTokenPhrases = {
  "auth-token.store-silent": "the secret store did not answer",
} as const satisfies Phrases<"auth-token">;
