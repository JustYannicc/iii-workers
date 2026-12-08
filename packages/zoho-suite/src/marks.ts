// Whether a function reads or writes, said once per contract: `defineFunction({ ...writes, … })`.
// The same marks as google-suite's: the rules learn from a contract's `guard` facts which calls
// write and for which account. `readOnly` is in iii-effect today; `guard` arrives with the guard,
// and until then defineFunction leaves it out. Both copies belong in connect's kit.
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

/** The function adds, changes or deletes something in the account. */
export const writes = { guard: { facts: factsOf("write") } } as const;
