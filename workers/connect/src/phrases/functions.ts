// What functions.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const functionsPhrases = {
  "functions.not-removed":
    "It could not be removed: its session could not be deleted ({{why}}). Remove it again.",
  "functions.rename-web":
    "{{suite}} is signed in by web-sessions under this name; remove it and connect it again under the new one",
  "functions.inputs-not-moved":
    "{{suite}}'s inputs could not be moved to the new name; it keeps the old one",
  "functions.mcp":
    "{{service}} is an MCP server: call its tools through mcp-client",
  "functions.web":
    "{{service}} is used through its own pages: call its worker's functions, which go through web-sessions",
  "functions.no-role": "{{service}} does not sign requests as a role",
  "functions.target-or-role":
    "a request goes to a target or is signed as a role, not both",
  "functions.no-targets":
    "{{service}} declares no discovered origins, so a request names no target",
  "functions.no-site":
    "{{service}} sends every request to its own address; it takes no site",
} as const satisfies Phrases<"functions">;
