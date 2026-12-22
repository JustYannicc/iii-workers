// What input-functions.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const inputFunctionsPhrases = {
  "input-functions.store-silent": "the secret store did not answer",
  "input-functions.not-kept": "it could not be kept; give it again",
  "input-functions.not-declared": "{{service}} declares no input of that name",
  "input-functions.file-needed": "the input is a file: give its bytes",
  "input-functions.text-needed": "the input is a text: give it",
} as const satisfies Phrases<"input-functions">;
