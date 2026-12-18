// What secret-answers.ts selects, said where a request goes through the wrong door: connect's own
// words, rendered by said.ts. Never the path, which is the caller's.
import type { Phrases } from "../said-spec.ts";

export const secretAnswersPhrases = {
  "secret-answers.secret-path":
    "{{service}} names this path's answer as key material: send it with connect::request-secret",
  "secret-answers.not-secret-path":
    "{{service}} does not name this path's answer as key material: send it with connect::request",
} as const satisfies Phrases<"secret-answers">;
