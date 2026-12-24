// Anything that only reads goes ahead. Whether a call only reads is the function's own word: its
// contract's `readOnly`, as the guard and the gate's policy both see it.
import { continues, defineRule, skips } from "../rule.ts";

export const readsGoAhead = defineRule({
  decide: (call) =>
    call.facts.effect === "read"
      ? continues(`${call.function} only reads`)
      : skips,
  examples: [
    {
      call: { effect: "read", function: "reader::read", kind: "agent" },
      expect: "continue",
      says: "An agent reading a page goes ahead: the function says it only reads.",
    },
    {
      call: { effect: "write", function: "mail::send", kind: "agent" },
      expect: "skip",
      says: "An agent sending mail is not this rule's business; an agent's call no rule allows is stopped for a person by default.",
    },
    {
      call: { effect: "read", function: "mail::purge", kind: "agent" },
      expect: "continue",
      says: "A reading function goes ahead under this rule even when it is on never-run's list; then never-run's deny wins and the call is refused.",
    },
  ],
  functions: ["*"],
  functionsMean:
    "Let only these functions run unasked when they say they only read, with * for any text, leaving all other reads to the remaining rules and defaults.",
  modeMeans:
    "on lets reads run unasked, while watch only logs them and off skips this rule, both leaving reads to the other rules and, if none answers, to the default for that caller.",
  id: "reads-go-ahead",
  params: {},
  title: "Reads go ahead",
  help: "Let functions that say they only read run unasked, whoever calls them, unless another rule stops them.",
  sentence:
    "Anything that only reads goes ahead, whoever asks, unless another rule refuses or holds it. Only reads means the function marks itself read-only.",
});
