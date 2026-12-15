// What key-bindings.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const keyBindingsPhrases = {
  "key-bindings.nowhere":
    "connect keeps no record that this key was given for this service at this address, so it sends it nowhere. Paste the key again on the Connections page.",
} as const satisfies Phrases<"key-bindings">;
