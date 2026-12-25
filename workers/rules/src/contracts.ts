// What the worker offers. `rules::check` is approval-gate's policy for an agent's call;
// `rules::decide` is iii-effect's contract (`decide`), the guard's question for any other caller;
// each rule is `rules::<id>` (`src/rules/`), which both ask. A worker that calls these imports this
// file.
import { Schema } from "effect";
import { Answer, defineFunction, RulesNotReady } from "iii-effect";

import { RuleAnswerKind, RuleMode } from "./rule.ts";
import {
  heldAccountWrites,
  madeUpAddresses,
  neverRun,
  outsideDocuments,
  playsFromOwnStorage,
  readsGoAhead,
} from "./rules/index.ts";

export { decide } from "iii-effect";

/** Each rule as a function, `rules::<id>`: what rules::check and rules::decide ask. */
export const neverRunRule = neverRun.contract;
export const heldAccountWritesRule = heldAccountWrites.contract;
export const readsGoAheadRule = readsGoAhead.contract;
export const playsFromOwnStorageRule = playsFromOwnStorage.contract;
export const madeUpAddressesRule = madeUpAddresses.contract;
export const outsideDocumentsRule = outsideDocuments.contract;

/**
 * The policy approval-gate asks for an agent's call none of its inline rules match (its `policy`
 * setting): the rules' answer for a caller of kind agent.
 */
export const check = defineFunction({
  // Only the gate asking for itself is answered from a conversation, never a call it runs for a client.
  callerBound: true,
  description:
    "Approval-gate's policy: allow, deny or needs_approval for one agent call that none of the gate's inline rules match. The rules decide as for any agent; a call counts as reading when its function is marked read-only. Asking changes nothing.",
  // Before the rules have read their settings it fails, and the gate denies the call.
  error: RulesNotReady,
  guard: {
    unguarded: "It is approval-gate's question; asking it runs nothing.",
  },
  id: "rules::check",
  input: Schema.Struct({
    args: Schema.Json.annotate({
      description:
        "The call's arguments, credentials already redacted by the gate.",
    }),
    function_id: Schema.String.annotate({
      description: "The function the agent wants to call.",
    }),
    judged: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "The gate asks because the function is on its always_judge list: allow then means that nothing was found, and the gate goes on as if the function were not listed.",
      })
    ),
    namespace: Schema.optionalKey(Schema.String),
    session_id: Schema.String.annotate({ description: "The agent's session." }),
  }),
  output: Schema.Struct({
    decision: Schema.Literals(["allow", "deny", "needs_approval"]),
    reason: Schema.optionalKey(Schema.String),
    rule_id: Schema.optionalKey(Schema.String),
  }),
  readOnly: true,
});

export const list = defineFunction({
  description:
    "Lists the rules as a person reads them: each rule's sentence, its examples, which functions it looks at and whether it is on, with what happens when no rule answers and what runs while the rules are not running.",
  // Before the rules have read their settings it fails, rather than show the defaults as a person's.
  error: RulesNotReady,
  guard: { unguarded: "It only reads the rules' own settings." },
  id: "rules::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    mode: RuleMode,
    rules: Schema.Array(
      Schema.Struct({
        examples: Schema.Array(
          Schema.Struct({
            answer: RuleAnswerKind,
            says: Schema.String,
          })
        ),
        function: Schema.String,
        functions: Schema.Array(Schema.String),
        id: Schema.String,
        mode: RuleMode,
        sentence: Schema.String,
      })
    ),
    runWhenRulesAway: Schema.Array(Schema.String),
    whenNoRuleApplies: Schema.Struct({
      agent: Answer,
      approved: Answer,
      automation: Answer,
      program: Answer,
      schedule: Answer,
      unidentified: Answer,
      unknown: Answer,
      web: Answer,
      worker: Answer,
    }),
  }),
  readOnly: true,
});
