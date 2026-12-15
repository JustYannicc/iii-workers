// What amazon-sign-in.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const amazonSignInPhrases = {
  "amazon-sign-in.expired":
    "The code ran out before it was entered at Amazon. Start {{service}}'s sign-in again.",
  "amazon-sign-in.store": "The sign-in could not be saved.",
  "amazon-sign-in.not-registered":
    "Amazon did not register the device for {{service}}. Start the sign-in again.",
  "amazon-sign-in.wrong-person":
    "The code was entered by another account of {{service}} than this one. Enter it as this account, or give this one a name of its own.",
  "amazon-sign-in.already-connected":
    "This account of {{service}} is already connected under another name.",
  "amazon-sign-in.not-saved":
    "The device was registered but could not be saved here. Remove it at Amazon and try again in a moment.",
  "amazon-sign-in.not-amazon":
    "{{service}} does not sign in as an Amazon device.",
  "amazon-sign-in.busy":
    "Too many sign-ins were started and not finished. Wait a few minutes and try again.",
  "amazon-sign-in.no-code":
    "Amazon did not give a code for {{service}}. Try again in a moment.",
} as const satisfies Phrases<"amazon-sign-in">;
