// What token-store.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const tokenStorePhrases = {
  "token-store.read-denied":
    "This server can’t access the saved sign-in or key. Ask the server owner to check access.",
  "token-store.no-answer": "iii's secrets worker refused or did not answer",
} as const satisfies Phrases<"token-store">;
