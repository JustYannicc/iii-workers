// What accounts.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const accountsPhrases = {
  "accounts.name-given":
    "That is, or may have been, the name of another account. Pick another one.",
  "accounts.agents-changed":
    "That name now belongs to a different account. Nothing was changed. Check the account and try again.",
  "accounts.no-agents-tools":
    "{{suite}} has no tools of its own for agents here, so nothing was changed",
  "accounts.agents-sign-in-first":
    "this {{suite}} account has no sign-in for agents that works, so they cannot use its own tools yet and nothing was changed",
} as const satisfies Phrases<"accounts">;
