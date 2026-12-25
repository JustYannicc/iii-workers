// What owner-only.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const ownerOnlyPhrases = {
  // aws tells by this id that nothing was sent (its src/send.ts).
  "owner-only.caller-unknown":
    "iii did not say which of its workers is asking; try again",
} as const satisfies Phrases<"owner-only">;
