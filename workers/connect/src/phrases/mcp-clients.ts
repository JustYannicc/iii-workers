// What mcp-clients.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const mcpClientsPhrases = {
  "mcp-clients.store-refused":
    "the secret store did not take the client's bearer; nothing was made",
} as const satisfies Phrases<"mcp-clients">;
