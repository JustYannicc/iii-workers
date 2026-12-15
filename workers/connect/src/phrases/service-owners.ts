// What service-owners.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const serviceOwnersPhrases = {
  "service-owners.this": "This service",
  "service-owners.named": "{{service}}",
  "service-owners.no-worker-name":
    "{{who}} was registered by a connection with no worker name; a service is registered by its worker",
  "service-owners.belongs":
    "{{who}} belongs to another worker. Whoever runs the engine names its owner in CONNECT_SERVICE_OWNERS",
  "service-owners.accounts-no-owner":
    "{{who}} has accounts and no owner yet: only a worker named exactly like its id may take it. Whoever runs the engine names its owner in CONNECT_SERVICE_OWNERS",
  "service-owners.no-owner":
    "{{who}} has no owner yet: only a worker named like its id, or one whose name and a dash begin it, may take it. Whoever runs the engine names its owner in CONNECT_SERVICE_OWNERS",
  "service-owners.kept":
    "{{service}} has no owner and its suite has accounts. Let the worker named like its id register it, then remove it.",
} as const satisfies Phrases<"service-owners">;
