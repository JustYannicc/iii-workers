// What sign-in-here.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const signInHerePhrases = {
  "sign-in-here.why.not-oauth":
    "This service is not signed in through a consent page.",
  "sign-in-here.why.no-pkce":
    "This service does not say it protects its sign-in code with PKCE, so the sign-in opens in a new tab.",
  "sign-in-here.why.not-configured":
    "connect's public address is not an https address the service can send you back to, so the sign-in opens in a new tab.",
  "sign-in-here.why.unsupported":
    "iii's browser has no sign-in tabs connect can close, so the sign-in opens in a new tab.",
  "sign-in-here.why.unknown":
    "iii's browser did not say whether it can open the sign-in, so it opens in a new tab.",
  "sign-in-here.finishing":
    "connect is finishing this sign-in. This page goes on by itself in a moment.",
  "sign-in-here.finishing-long":
    "This takes longer than it should. The page keeps trying. If it stays like this, start the sign-in again.",
  "sign-in-here.already-finished":
    "This sign-in already finished. Close this tab: the Connections page in iii's console shows the account.",
  "sign-in-here.why.no-browser":
    "iii's browser is not running, so the sign-in opens in a new tab.",
  "sign-in-here.why.not-allowed":
    "iii's browser would not open the sign-in for connect, so it opens in a new tab. Its operator may not have allowed connect's sign-in path there.",
  "sign-in-here.why.moved":
    "A service this sign-in asks for has moved, so the sign-in opens in a new tab to confirm it.",
  "sign-in-here.why.other":
    "The sign-in cannot open in iii's browser now, so it opens in a new tab.",
} as const satisfies Phrases<"sign-in-here">;
