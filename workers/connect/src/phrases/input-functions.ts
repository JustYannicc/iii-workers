// What input-functions.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const inputFunctionsPhrases = {
  "input-functions.store-silent": "the secret store did not answer",
  "input-functions.not-kept": "the file could not be kept; give it again",
  "input-functions.not-declared": "{{service}} declares no input of that name",
  "input-functions.file-needed": "the input is a file: give its bytes",
  "input-functions.given-on-page":
    "the input is given on the Accounts page, which keeps it under the name connect derives",
  "input-functions.not-alone":
    "the input's secret is not given to connect alone",
} as const satisfies Phrases<"input-functions">;
