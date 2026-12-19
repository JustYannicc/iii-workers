// What the declared-*.ts files say, by phrase id: connect's own words, rendered by said.ts. None
// names a worker or a secret: only the declared service, by the name it is declared under.
import type { Phrases } from "../said-spec.ts";

export const declaredPhrases = {
  "declared.kept-elsewhere": "A key for this is already kept on this server.",
  "declared.paste-it": "Paste the key: it is given to {{service}} as it is.",
  "declared.not-kept": "connect could not keep the key. Try again.",
} as const satisfies Phrases<"declared">;
