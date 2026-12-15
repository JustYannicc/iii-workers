// What discovered.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const discoveredPhrases = {
  "discovered.not-listed":
    "{{service}} did not list what the account reaches: {{reason}}",
  "discovered.not-json": "its answer is not JSON",
  "discovered.not-certain": "its answer cannot be read with certainty",
  "discovered.same-id": "it lists more than one item under the same id",
  "discovered.renewed-refused":
    "{{service}} refused a sign-in that had just been renewed.",
  "discovered.refusal.address": "address",
  "discovered.refusal.certificate": "certificate",
  "discovered.refusal.host": "host",
  "discovered.refusal.not_https": "not_https",
  "discovered.refusal.private": "private",
  "discovered.refusal.unreadable": "unreadable",
  "discovered.refused": "{{why}} {{count}}",
  "discovered.listed": "{{first}}, {{rest}}",
  "discovered.lists-none": "it lists none",
  "discovered.path-only":
    "a request to a target goes to a path of it, not to another address",
  "discovered.no-input":
    "{{service}}: a request to a target carries no input of the person's",
  "discovered.no-token": "it comes with no token",
  "discovered.no-address": "no address of it may carry its token ({{refused}})",
  "discovered.none-answered":
    "none of its {{count}} addresses answered: {{last}}",
  "discovered.no-such-target":
    "{{service}} lists no such target for this account",
  "discovered.target-failed": "{{service}}: the target: {{reason}}",
} as const satisfies Phrases<"discovered">;
