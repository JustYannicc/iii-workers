// The API keys entered at the proxy, as numbers only.
import * as Schema from "effect/Schema";

/** The proxy's own names for the kinds of key it takes. Any other name is counted as `other`. */
export const KEY_PROVIDERS = [
  "claude",
  "codex",
  "gemini",
  "gemini-interactions",
  "meta",
  "vertex",
  "xai",
] as const;

const Entered = Schema.Struct({ keys: Schema.Int, requests: Schema.Int });

const Counts = Schema.Struct({
  claude: Entered,
  codex: Entered,
  gemini: Entered,
  "gemini-interactions": Entered,
  meta: Entered,
  other: Entered,
  vertex: Entered,
  xai: Entered,
});
export type EnteredCounts = typeof Counts.Type;

export const EnteredKeys = Schema.Union([
  Counts,
  Schema.Literal("unknown"),
]).annotate({
  description:
    "The API keys entered at the proxy, which are not among the accounts: how many per provider, and the requests that went over them since the proxy started. `other` is every provider without a name of its own here. `unknown` when the proxy gave no answer that could be read.",
});
