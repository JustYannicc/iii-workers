// Whether a function reads or writes, said once per contract: `defineFunction({ ...writes, … })`.
// The rules (the `rules` worker) hold writes on some accounts, and they learn which calls write and
// for which account from the contract's `guard` facts.
//
// `readOnly` is in iii-effect today: MCP hosts show it, and a view may call such a function.
// `guard` arrives with the guard in iii-effect; until then defineFunction leaves it out and
// nothing is asked, and once it is there every contract built with these marks states its facts
// without being touched again.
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
