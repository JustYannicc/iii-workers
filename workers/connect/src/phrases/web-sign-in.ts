// What web-sign-in.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const webSignInPhrases = {
  "web-sign-in.not-web":
    "{{suite}} is not signed in through a site's own pages",
  "web-sign-in.no-keeper":
    "{{suite}}'s sign-in could not be started: signing in to websites is not running on this machine. Nothing for you to do; try again once it runs.",
  "web-sign-in.not-kept": "{{suite}} was not connected: {{why}}",
  "web-sign-in.not-started":
    "{{suite}}'s sign-in could not be started: signing in to websites did not answer. Try again in a moment.",
  "web-sign-in.not-continued":
    "{{suite}}'s sign-in could not go on: signing in to websites did not answer. Try again in a moment.",
  "web-sign-in.why.unknown-site":
    "This site's worker is not running on this machine, so its sign-in is not set up here.",
  "web-sign-in.why.route-unavailable":
    "This site goes out through an exit node, and the server's connection to it isn't up.",
  "web-sign-in.why.browser-unavailable":
    "iii's browser is not answering, so the sign-in page cannot open. Nothing for you to do; this comes back once the browser runs.",
  "web-sign-in.why.no-keeper":
    "Signing in to websites is not running on this machine. Nothing for you to do; this comes back once it runs.",
  "web-sign-in.why.not-answered":
    "Signing in to websites did not answer just now. Try again in a moment.",
  "web-sign-in.why.other":
    "This sign-in cannot start right now. Try again in a moment.",
} as const satisfies Phrases<"web-sign-in">;
