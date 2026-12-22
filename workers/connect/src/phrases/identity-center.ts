// What identity-center.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const identityCenterPhrases = {
  "identity-center.answered": "AWS answered {{answer}}: {{reason}}",
  "identity-center.unreadable": "AWS's {{what}} could not be read",
  "identity-center.what.token": "token",
  "identity-center.what.role-credentials": "role credentials",
  "identity-center.what.client-registration": "client registration",
  "identity-center.what.device-authorization": "device authorization",
  "identity-center.not-answered": "AWS did not answer: {{why}}",
  "identity-center.not-a-region": "that is not an AWS region",
  "identity-center.portal-answered": "the access portal answered {{answer}}",
  "identity-center.request-refused":
    "AWS refused connect's request to start the sign-in, {{answer}}: {{reason}}",
  "identity-center.link-not-aws":
    "AWS's sign-in link is not of a form connect knows, so the sign-in was not started",
  "identity-center.code-not-aws":
    "AWS's sign-in code is not one connect can show, so the sign-in was not started",
} as const satisfies Phrases<"identity-center">;
