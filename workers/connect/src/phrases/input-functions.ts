// What input-functions.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const inputFunctionsPhrases = {
  "input-functions.store-silent": "the secret store did not answer",
  "input-functions.not-kept": "it could not be kept; give it again",
  "input-functions.not-asked":
    "the account is not there any more, or was changed just then; try again",
  "input-functions.for-whom-changed":
    "it is not asked for any more, or for somebody else: open it again",
  "input-functions.not-declared": "{{service}} declares no input of that name",
  "input-functions.file-needed": "the input is a file: give its bytes",
  "input-functions.text-needed": "the input is a text: give it",
} as const satisfies Phrases<"input-functions">;
