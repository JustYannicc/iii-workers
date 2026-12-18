// What sign-in-here.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const signInHerePhrases = {
  "sign-in-here.why.not-oauth":
    "This service is not signed in through a consent page.",
  "sign-in-here.why.no-pkce":
    "This service does not say it protects its sign-in code with PKCE, so the sign-in opens in a new tab.",
  "sign-in-here.why.no-browser":
    "iii's browser is not running, so the sign-in opens in a new tab.",
  "sign-in-here.why.not-allowed":
    "iii's browser did not open the sign-in, so it opens in a new tab. Its operator may not have allowed connect's sign-in path there.",
  "sign-in-here.why.moved":
    "A service this sign-in asks for has moved, so the sign-in opens in a new tab to confirm it.",
  "sign-in-here.why.other":
    "The sign-in cannot open in iii's browser now, so it opens in a new tab.",
} as const satisfies Phrases<"sign-in-here">;
