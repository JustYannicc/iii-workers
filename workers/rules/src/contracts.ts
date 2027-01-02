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
  title: "Check a call against the rules",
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

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Looking = Schema.Struct({
  allowed: Count.annotate({
    description: "Stopped, and the person let it run.",
  }),
  denied: Count.annotate({ description: "Stopped, and the person said no." }),
  looked: Count.annotate({
    description: "Calls the gate had judged and something was looked up about.",
  }),
  stopped: Schema.Record(Schema.String, Count).annotate({
    description:
      "How many of them the rule had something against, by what it found: long, code, site, stranger and so on. In watch mode they ran all the same.",
  }),
});

/** One day's numbers, as kept in iii's state. */
export const DaySchema = Schema.Struct({
  addresses: Looking,
  documents: Looking,
});

export const counts = defineFunction({
  description:
    "How often the rules about web addresses and documents looked at an agent's call, stopped it, and what the person answered, per day for the last 60 days. Numbers only.",
  guard: { unguarded: "It reads this worker's own numbers." },
  id: "rules::counts",
  input: Schema.Struct({}),
  internal: true,
  output: Schema.Struct({
    days: Schema.Array(
      Schema.Struct({
        counts: DaySchema,
        day: Schema.String.annotate({ description: "The day, in UTC." }),
      })
    ),
  }),
  readOnly: true,
});

export const countAnswer = defineFunction({
  // Only the engine's own delivery to this worker's observer counts.
  callerBound: true,
  description:
    "Counts how a person answered a call these rules had stopped. The target of this worker's observer of approval::on-pending-resolved; from anyone else it counts nothing.",
  guard: { unguarded: "It adds one to this worker's own numbers." },
  id: "rules::count-answer",
  // What iii delivers to an observer's target: the event stands in `input`.
  input: Schema.Struct({
    input: Schema.Struct({
      function_id: Schema.String,
      outcome: Schema.String.annotate({
        description: "allow, deny, or aborted when nobody answered.",
      }),
      session_id: Schema.String,
    }),
  }),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({}),
});

export const list = defineFunction({
  title: "List the rules",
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
