// What request-headers.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const requestHeadersPhrases = {
  "request-headers.send": "api.send_headers",
  "request-headers.pass": "api.pass_headers",
  "request-headers.not-declarable":
    "{{field}} may not name a header that belongs to the request itself or could carry a credential",
} as const satisfies Phrases<"request-headers">;
