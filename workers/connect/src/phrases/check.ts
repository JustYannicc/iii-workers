// What check.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const checkPhrases = {
  "check.identity-moved":
    "{{suite}} now says who is signed in at another address. Sign in again to confirm it.",
  "check.no-longer-allowed":
    "{{service}} says this {{what}} is no longer allowed to read the account.",
  "check.sign-in": "sign-in",
  "check.offline": "This server couldn't reach the network.",
  "check.key": "key",
  "check.answered": "{{service}} answered {{answer}}",
} as const satisfies Phrases<"check">;
