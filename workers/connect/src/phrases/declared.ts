// What the declared-*.ts files say, by phrase id: connect's own words, rendered by said.ts. None
// names a worker or a secret: only the declared service, by the name it is declared under.
import type { Phrases } from "../said-spec.ts";

export const declaredPhrases = {
  "declared.kept-elsewhere": "A key for this is already kept on this server.",
  "declared.kept-unreadable":
    "A key for this is already kept on this server, and this page can't replace it. Whoever runs this server needs to remove it first.",
  "declared.passes-on":
    "The next {{service}} account you add can take its place.",
  "declared.paste-it": "Paste the key: it is given to {{service}} as it is.",
  "declared.not-kept": "connect could not keep the key. Try again.",
  "declared.no-copy": "{{service}} keeps no copy whose key could be replaced.",
  "declared.not-shaped": "That doesn't look like a key for {{service}}.",
  "declared.one-time-link":
    "A key for {{service}} is given once, by pasting it on the Connections page: it keeps no account to link.",
  "declared.copy-only":
    "{{service}} accounts are used only through the copy connect keeps for their worker.",
  "declared.start-in-console":
    "{{service}} is connected from the Connections page in iii's console, not with a link.",
} as const satisfies Phrases<"declared">;
