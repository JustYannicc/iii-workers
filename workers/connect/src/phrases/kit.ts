// What kit.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const kitPhrases = {
  "kit.connect-silent": "connect did not answer",
  "kit.exact-refused": "the exact account could not be used",
  "kit.not-a-file": "the answer to a download was not a file",
  "kit.not-expected": "the answer did not match what the function expects",
} as const satisfies Phrases<"kit">;
