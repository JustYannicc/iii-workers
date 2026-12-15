// What amazon.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const amazonPhrases = {
  "amazon.answered": "Amazon answered {{answer}}",
  "amazon.answered-code": "Amazon answered {{answer}} ({{code}})",
  "amazon.unreadable": "Amazon's {{what}} could not be read",
  "amazon.what.code": "code",
  "amazon.what.code-lifetime": "code's lifetime",
  "amazon.what.token": "token",
  "amazon.what.registration": "registration",
  "amazon.not-answered": "Amazon did not answer: {{why}}",
  "amazon.other-device": "the registration belongs to another device",
  "amazon.unkept-customer":
    "Amazon said who signed in in a form connect will not keep. Remove the device at Amazon and sign in again.",
} as const satisfies Phrases<"amazon">;
