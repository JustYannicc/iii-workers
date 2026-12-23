// What device-sign-in.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const deviceSignInPhrases = {
  "device-sign-in.invalid-name":
    "That name cannot be used. Pick a short one made of letters and digits, such as work.",
  "device-sign-in.over":
    "This sign-in is over or was never started here. Start it again.",
  "device-sign-in.other-site":
    "This account is connected to another access portal now. Use Add another account for this one.",
  "device-sign-in.already-connected":
    "This access portal is already connected under another name.",
  "device-sign-in.not-saved":
    "The sign-in worked but could not be saved here. Try again in a moment.",
  "device-sign-in.not-center":
    "{{service}} does not sign in through IAM Identity Center.",
  "device-sign-in.busy":
    "Too many sign-ins were started and not finished. Wait a few minutes and try again.",
  "device-sign-in.which-region": "Say which region to use, such as us-east-1.",
  "device-sign-in.region-differs":
    "This access portal's address names its own region, and the region given is another. Leave the region empty, or give the one in the address.",
  "device-sign-in.not-started":
    "AWS did not start the sign-in for the access portal and region given. Check both and try again.",
  "device-sign-in.not-recognised":
    "AWS answered, but iii does not recognise the sign-in link or answer it sent. This is a fault in iii, not in what you entered.",
  "device-sign-in.not-reached":
    "AWS could not be reached in that region. Check the region, or try again in a moment.",
  "device-sign-in.request-refused":
    "AWS refused iii's request to start the sign-in, without naming the access portal or region as the cause. Try again in a moment. If it keeps failing, look at Connect's log.",
  "device-sign-in.aws-trouble":
    "AWS had trouble starting the sign-in. Try again in a moment.",
  "device-sign-in.expired":
    "The code ran out before it was approved at AWS. Start {{service}}'s sign-in again.",
  "device-sign-in.store": "The sign-in could not be saved.",
  "device-sign-in.declined":
    "{{service}} was not connected, because access was declined at AWS.",
  "device-sign-in.not-finished":
    "AWS did not finish the sign-in. Start {{service}}'s sign-in again.",
} as const satisfies Phrases<"device-sign-in">;
