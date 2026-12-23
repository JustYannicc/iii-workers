// What web-accounts.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const webAccountsPhrases = {
  "web-accounts.why.account-not-found": "account_not_found",
  "web-accounts.reason.account-not-found":
    "Add this account on the Connections page and finish signing in there.",
  "web-accounts.why.check-refused": "check_refused",
  "web-accounts.why.sign-in-incomplete": "sign_in_incomplete",
  "web-accounts.why.sign-in-unavailable": "sign_in_unavailable",
  "web-accounts.why.not-confirmed": "not_confirmed",
  "web-accounts.reason.not-confirmed":
    "We couldn't confirm the sign-in. If you finished it, press Check again; you don't have to sign in again. If you didn't, press Sign in again.",
  "web-accounts.reason.not-confirmed-connected":
    "We couldn't confirm the new sign-in. The one from before still works.",
  "web-accounts.reason.check-refused":
    "The site refused the sign-in check. Try signing in again later.",
  "web-accounts.reason.check-status":
    "The site refused the sign-in check (HTTP {{status}}). Try signing in again later.",
  "web-accounts.reason.sign-in-incomplete":
    "Time ran out or the tab closed. Sign in again and press Continue when you finish.",
  "web-accounts.reason.sign-in-unavailable":
    "Your sign-in couldn’t be checked or saved. Try again in a moment.",
  "web-accounts.why.consent": "consent",
  "web-accounts.why.unexpected-redirect": "unexpected_redirect",
  "web-accounts.reason.consent":
    "The site asks for your consent. Review the request in the Browser before continuing.",
  "web-accounts.reason.unexpected-redirect":
    "The site sent you to another page. Open it in the Browser and check what it asks for before trying again.",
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
    "The site asks you to confirm who you are. Finish the security check in the Browser.",
  "web-accounts.reason.never-signed-in": "It has not been signed in yet.",
  "web-accounts.reason.second-factor":
    "The site asks for a second step, such as a code.",
  "web-accounts.reason.sign-in-failed":
    "The site did not confirm sign-in. Check the Browser for another step and try again.",
  "web-accounts.reason.signed-out":
    "The site returned to sign-in. Finish signing in before pressing Continue.",
  "web-accounts.reason.other": "The site needs you to sign in again.",
} as const satisfies Phrases<"web-accounts">;
