// What signed.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const signedPhrases = {
  "signed.only-identity-center":
    "api.signed is for an Identity Center sign-in, whose roles sign requests",
  "signed.named-twice": "api.signed names one origin twice",
  "signed.https-origins-only":
    "api.signed takes HTTPS origins only (scheme and host) as an origin's base_url",
  "signed.not-a-region": "api.signed names a region that is not an AWS region",
  "signed.no-such-origin": "{{service}} signs no requests for the origin named",
  "signed.renewed-refused":
    "{{service}} refused a sign-in that had just been renewed.",
  "signed.body-or-bytes":
    "body_base64 goes with content_type and without body: send JSON or bytes, not both",
  "signed.input-stays":
    "{{service}}: an input goes only to the service's API, not to a signed origin",
  "signed.not-signed": "the request could not be signed",
  "signed.not-answered":
    "{{service}} did not answer at a signed origin: {{why}}",
} as const satisfies Phrases<"signed">;
