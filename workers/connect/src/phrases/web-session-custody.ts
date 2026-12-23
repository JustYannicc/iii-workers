// What web-session-custody.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const webSessionCustodyPhrases = {
  "web-session-custody.deleted":
    "The web session's secret was deleted while connect looked at it; try again",
  "web-session-custody.store-silent": "the secret store did not answer",
  "web-session-custody.not-a-keeper":
    "only the workers this engine names as keepers keep web sessions",
  "web-session-custody.removed-meanwhile":
    "it was removed while it was being made. Try again.",
  "web-session-custody.name-taken":
    "another account is shown under that name. Choose another one.",
  "web-session-custody.unreadable":
    "Connect could not read the account. Its session was left alone.",
  "web-session-custody.leftover-not-deleted":
    "a session left under its name could not be deleted (the secret store did not answer). Try again.",
} as const satisfies Phrases<"web-session-custody">;
