// What testing.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const testingPhrases = {
  "testing.side-by-side":
    "the path puts two placeholders side by side: put the literal part in the template (/tasks/{task}/close), never in a param",
  "testing.input-signed":
    "an input goes only in a request sent with the account's token",
  "testing.refused": "{{service}}: {{reason}}",
  "testing.asked-for-other":
    "the request names another id than the input was asked for with (askInput), so connect would never send it: take one id for the ask, the marker and the request",
  "testing.no-site":
    "{{service}} sends every request to its own address; it takes no site",
  "testing.not-a-store":
    "{{service}} sends requests only to the stores its auth.sites lists; the site named is not one of them",
  "testing.no-watch":
    "a watch asks only for one of the exact requests connect lists for the service's watches (watch-requests.ts), and this is none of them",
  "testing.no-api":
    "a function that goes through the service's tools does not ask its API",
} as const satisfies Phrases<"testing">;
