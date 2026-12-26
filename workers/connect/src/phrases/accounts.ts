// What accounts.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const accountsPhrases = {
  "accounts.name-given":
    "That is, or may have been, the name of another account. Pick another one.",
} as const satisfies Phrases<"accounts">;
