// rules::check: the policy approval-gate asks for an agent's call that none of its own inline
// rules match (its `policy` setting). The same rules as the guard's, for a caller of kind agent;
// the gate holds the call in the agent's turn when the answer is needs_approval.
//
// The gate knows the function and its arguments, not what the function does: whether a call only
// reads comes from the function's own contract, which iii-effect registers on the engine as
// `read_only` metadata (`readOnly: true`). A function that does not say so counts as a write. The
// account is the call's `account` argument, where the function has one.
import { Effect, Option, Predicate, Schema } from "effect";
import { call, defineFunction, EvlogLogger, implement } from "iii-effect";

import { check } from "./contracts.ts";
import { evaluate } from "./evaluate.ts";
import type { Decision } from "./evaluate.ts";
import { HARNESS } from "./rule.ts";
import type { RuleCall } from "./rule.ts";
import { settingsRead } from "./settings.ts";

/** What the engine says of one function: only its metadata matters here. */
export const functionInfo = defineFunction({
  description: "One function as the engine lists it.",
  id: "engine::functions::info",
  input: Schema.Struct({ function_id: Schema.String }),
  output: Schema.Struct({
    metadata: Schema.optional(
      Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))
    ),
  }),
});

// A function's contract changes only when its worker restarts with new code; a minute is fresh
// enough, and the cap bounds a caller that names many functions.
const FRESH_MS = 60_000;
const known = new Map<
  string,
  { readonly readOnly: boolean; readonly at: number }
>();

/**
 * Whether the engine lists `id` as only reading. A lookup that fails counts as not, and is not
 * kept, so the next call asks again.
 */
const readOnlyOf = (id: string) =>
  Effect.gen(function* lookUp() {
    const cached = known.get(id);
    if (cached !== undefined && Date.now() - cached.at < FRESH_MS) {
      return cached.readOnly;
    }
    const answered = yield* call(
      functionInfo,
      { function_id: id },
      { timeout: "1 second" }
    ).pipe(
      Effect.map(({ metadata }) => metadata?.read_only === true),
      Effect.option
    );
    if (Option.isNone(answered)) {
      return false;
    }
    if (known.size >= 1024) {
      known.clear();
    }
    known.set(id, { at: Date.now(), readOnly: answered.value });
    return answered.value;
  });

const accountOf = (args: unknown) =>
  Predicate.hasProperty(args, "account") && typeof args.account === "string"
    ? args.account
    : undefined;

const ANSWER = {
  continue: "allow",
  deny: "deny",
  hold: "needs_approval",
} as const satisfies Record<
  Decision["decision"],
  (typeof check.output.Type)["decision"]
>;

export const checkLive = implement(check, (question) =>
  Effect.gen(function* checkHandler() {
    const log = yield* EvlogLogger;
    // Not ready fails the call: the gate denies a call whose policy cannot answer.
    const all = yield* settingsRead;
    const account = accountOf(question.args);
    // With the rules off nothing looks at what the call does: skip asking the engine.
    const readOnly =
      all.mode === "off" ? false : yield* readOnlyOf(question.function_id);
    const ruleCall: RuleCall = {
      caller: { kind: "agent", worker: HARNESS },
      facts: {
        effect: readOnly ? "read" : "write",
        ...(account === undefined ? {} : { account }),
      },
      function: question.function_id,
      input: question.args,
    };
    // The business key: the function, the session, what the rules saw. Never the arguments.
    log.set({
      rules: {
        facts: ruleCall.facts,
        function: question.function_id,
        mode: all.mode,
        session: question.session_id,
      },
    });
    const decided = yield* evaluate(ruleCall, all);
    // The rules in watch mode answer continue; the gate then lets the call through.
    const answer = {
      decision: ANSWER[decided.decision],
      reason: decided.reason,
      ...(decided.rule === undefined ? {} : { rule_id: decided.rule }),
    };
    log.set({
      rules: {
        decision: answer.decision,
        evaluated: decided.evaluated,
        reason: decided.reason,
        ...(decided.rule === undefined ? {} : { rule: decided.rule }),
      },
    });
    return answer;
  })
);
