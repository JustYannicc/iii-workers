// What check.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const checkPhrases = {
  "check.identity-moved":
    "{{suite}} now says who is signed in at another address. Sign in again to confirm it.",
  "check.no-longer-allowed":
    "{{service}} says this {{what}} is no longer allowed to read the account.",
  "check.sign-in": "sign-in",
  "check.offline": "This server couldn't reach the network.",
  "check.key": "key",
  "check.answered": "{{service}} answered {{answer}}",
  "check.refused":
    "{{service}} knows this account but doesn't allow what is needed with it. Sign in again and allow that access, or give a key that has it.",
  "check.unexpected":
    "{{service}} answered, but not as expected. It is checked again later.",
  "check.first-no":
    "{{service}} refused a check of this account. It is asked once more before that counts.",
  "check.not-launched":
    "The key is saved. Whether it works shows the next time iii's browser starts with it.",
  "check.launch-refused":
    "{{service}} didn't take the key when iii's browser started it.",
  "check.launch-downloading":
    "{{service}} was still downloading the last time iii's browser started, so it didn't run.",
  "check.launch-failed":
    "{{service}} didn't start the last time iii's browser launched it.",
  "check.unpaid":
    "{{service}} wants this account paid for before it can be used. Sort that out at {{service}}, then check it here.",
  "check.mcp-refused":
    "{{service}} knows this account but doesn't allow what is needed with it. Sign in again and allow that access.",
  "check.mcp-unpaid":
    "{{service}} wants this account paid for before it can be used. Sort that out at {{service}}.",
  "check.server-key-refused":
    "This server takes the saved key but doesn't allow what is needed with it. Change the key in its settings to one that has that access.",
  "check.server-refused":
    "This server takes the sign-in but doesn't allow what it needs. Sign in again and allow that access.",
  "check.server-refuses":
    "This server answers, but doesn't allow what is needed without a sign-in. Check its settings.",
  "check.server-unpaid":
    "This server wants the account paid for before it can be used. Sort that out there.",
} as const satisfies Phrases<"check">;
