// What kept-declared.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const keptDeclaredPhrases = {
  "kept-declared.path":
    "api.discovered.answers names a path that is not one under api.base_url without a query",
  "kept-declared.twice": "api.discovered.answers names one path twice",
  "kept-declared.too-deep":
    "api.discovered.answers keeps fields {{count}} levels deep; at most {{count2}}",
  "kept-declared.credential":
    "api.discovered.answers keeps a field named like a credential, the item token's or one withheld: such a field is never kept",
} as const satisfies Phrases<"kept-declared">;
