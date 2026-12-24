// What api.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const apiPhrases = {
  "api.not-its-address": "that address is not {{service}}'s",
  "api.path-refused": "{{service}}: {{reason}}",
  "api.not-a-path":
    "path must be a path under {{service}}'s api.base_url, such as /api/v1/tasks",
  "api.base-not-https": "{{service}}'s api.base_url is not an HTTPS address",
  "api.path-leaves":
    "the path leaves the only origin {{service}}'s token is sent to",
  "api.list-json-only":
    "{{service}}'s list of what the account reaches is read as JSON only: it takes no accept",
  "api.write-redirect-not-answered":
    "{{service}} did not answer: {{redirected}}, and there {{kind}}. If it was a change, look whether it was made before sending it again.",
  "api.redirect-not-answered":
    "{{service}} did not answer: {{redirected}}, and there {{kind}}",
  "api.untrusted":
    "{{service}} answered in a form connect cannot read with certainty, so nothing of the answer is passed on",
  "api.body-and-bytes":
    "body_base64 goes with content_type and without body: send JSON or bytes, not both",
  "api.header-not-taken":
    "{{service}} does not take a header it was given: only those its api.send_headers names",
  "api.not-answered": "{{service}} did not answer: {{kind}}",
  "api.renewed-refused":
    "{{service}} refused a sign-in that had just been renewed.",
} as const satisfies Phrases<"api">;
