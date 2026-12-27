// What kit.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const kitPhrases = {
  "kit.api-off":
    "has the API this needs switched off for the app iii signs in with. Signing in again doesn't help: the account on the Connections page has the button that switches it on",
  "kit.answer-lost":
    "connect sent this and got an answer, but could not pass it on.",
  "kit.connect-not-asked":
    "connect could not take the request, so nothing was sent; try again",
  "kit.connect-silent": "connect did not answer",
  "kit.exact-refused": "the exact account could not be used",
  "kit.not-a-file": "the answer to a download was not a file",
  "kit.not-expected": "the answer did not match what the function expects",
  "kit.redirected": "answered with a redirect that was not followed.",
  "kit.redirected-write":
    "Nobody can tell whether the change was made: look before sending it again.",
  "kit.request-unfit":
    "the request is not one connect takes, so nothing was sent",
  "kit.undecided": "answered without saying whether it did what was asked.",
  "kit.redirect-unknown":
    "connect is older than this worker and may have followed a redirect, so its answer is not passed on. The request may have been carried out. Update connect",
} as const satisfies Phrases<"kit">;
