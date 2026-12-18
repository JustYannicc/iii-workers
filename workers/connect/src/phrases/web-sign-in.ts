// What web-sign-in.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const webSignInPhrases = {
  "web-sign-in.not-web":
    "{{suite}} is not signed in through a site's own pages",
  "web-sign-in.no-keeper":
    "{{suite}}'s sign-in could not be started: the worker that keeps web sessions is not running.",
  "web-sign-in.not-kept": "{{suite}} was not connected: {{why}}",
  "web-sign-in.not-started":
    "{{suite}}'s sign-in could not be started: web-sessions did not answer, or does not know the site.",
  "web-sign-in.not-continued":
    "{{suite}}'s sign-in could not go on: web-sessions did not answer.",
  "web-sign-in.why.unknown-site":
    "No worker has described this site to web-sessions yet.",
  "web-sign-in.why.route-unavailable":
    "The network route this site needs is not up.",
  "web-sign-in.why.browser-unavailable":
    "iii's browser does not answer. Start it, then come back.",
  "web-sign-in.why.no-keeper":
    "The worker that keeps web sessions is not running.",
  "web-sign-in.why.not-answered": "web-sessions did not answer.",
  "web-sign-in.why.other": "web-sessions cannot start a sign-in now.",
} as const satisfies Phrases<"web-sign-in">;
