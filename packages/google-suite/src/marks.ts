// Whether a function reads or writes, said once per contract: `defineFunction({ ...writes, … })`.
// The rules (the `rules` worker) hold writes on some accounts. The guard learns which calls write
// and for which account from the contract's `guard` facts; approval-gate's policy, for an agent's
// call, learns it from `readOnly`, which the engine lists as `read_only`. These marks state both.
import { Predicate } from "effect";

type Effect = "read" | "write";

// Any input: a contract with no `account` field states the effect alone.
const factsOf =
  (effect: Effect) =>
  (input: object): { account?: string; effect: Effect } =>
    Predicate.hasProperty(input, "account") && typeof input.account === "string"
      ? { account: input.account, effect }
      : { effect };

/** The function changes nothing. */
export const reads = {
  guard: { facts: factsOf("read") },
  readOnly: true,
} as const;

/** The function sends, deletes, shares or changes something in the account. */
export const writes = { guard: { facts: factsOf("write") } } as const;
