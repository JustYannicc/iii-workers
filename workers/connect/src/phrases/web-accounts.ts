// What web-accounts.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const webAccountsPhrases = {
  "web-accounts.why.captcha": "captcha",
  "web-accounts.why.confirm-identity": "confirm_identity",
  "web-accounts.why.never-signed-in": "never_signed_in",
  "web-accounts.why.second-factor": "second_factor",
  "web-accounts.why.sign-in-failed": "sign_in_failed",
  "web-accounts.why.signed-out": "signed_out",
  "web-accounts.why.unknown": "unknown",
  "web-accounts.reason.captcha":
    "The site wants to see that a person is there.",
  "web-accounts.reason.confirm-identity":
    "The site asks you to confirm who you are.",
  "web-accounts.reason.never-signed-in": "It has not been signed in yet.",
  "web-accounts.reason.second-factor":
    "The site asks for a second step, such as a code.",
  "web-accounts.reason.sign-in-failed": "The sign-in did not go through.",
  "web-accounts.reason.signed-out": "The site signed it out.",
  "web-accounts.reason.other": "The site needs you to sign in again.",
} as const satisfies Phrases<"web-accounts">;
