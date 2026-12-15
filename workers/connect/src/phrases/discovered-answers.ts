// What discovered-answers.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const discoveredAnswersPhrases = {
  "discovered-answers.withheld":
    "{{service}}'s answer is withheld: its worker did not declare it, or it names an item the account's list does not hold. The request was sent; do not repeat a write on this failure alone.",
} as const satisfies Phrases<"discovered-answers">;
