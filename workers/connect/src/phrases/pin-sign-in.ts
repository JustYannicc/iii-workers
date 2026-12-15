// What pin-sign-in.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const pinSignInPhrases = {
  "pin-sign-in.no-client":
    "Connect could not keep its id for this sign-in. Try again in a moment.",
  "pin-sign-in.no-identity":
    "{{suite}} did not say who signed in. Nothing was saved.",
  "pin-sign-in.would-not-say":
    "{{suite}} accepted the code but would not say who signed in. Nothing was saved.",
  "pin-sign-in.wrong-person":
    "The code was confirmed by another account of {{suite}} than this one. Confirm it as this account, or give this one a name of its own.",
  "pin-sign-in.already-connected":
    "This account of {{suite}} is already connected under another name.",
  "pin-sign-in.not-saved":
    "The sign-in worked but could not be saved here. Try again in a moment.",
  "pin-sign-in.declined": "{{suite}} refused this sign-in. Start it again.",
  "pin-sign-in.expired":
    "The code ran out before it was confirmed at {{suite}}. Start the sign-in again.",
  "pin-sign-in.not-pin": "{{service}} does not sign in with a code.",
  "pin-sign-in.busy":
    "Too many sign-ins were started and not finished. Wait a few minutes and try again.",
  "pin-sign-in.not-started":
    "{{suite}} did not start the sign-in. Try again in a moment.",
} as const satisfies Phrases<"pin-sign-in">;
