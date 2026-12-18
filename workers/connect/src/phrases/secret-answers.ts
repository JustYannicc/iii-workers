// What secret-answers.ts selects, said where a request goes through the wrong door: connect's own
// words, rendered by said.ts. Never the path, which is the caller's.
import type { Phrases } from "../said-spec.ts";

export const secretAnswersPhrases = {
  "secret-answers.secret-path":
    "{{service}} names this path's answer as key material: send it with connect::request-secret",
  "secret-answers.not-secret-path":
    "{{service}} does not name this path's answer as key material: send it with connect::request",
  "secret-answers.narrowed":
    "{{service}} was registered naming answers that hold key material this description no longer names, and accounts use it: to drop one, remove its accounts on the Connections page and register it again",
} as const satisfies Phrases<"secret-answers">;
