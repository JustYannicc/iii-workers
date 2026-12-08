// rules::check: the policy approval-gate asks for an agent's call that none of its own inline
// rules match (its `policy` setting). The same rules as the guard's, for a caller of kind agent;
// the gate holds the call in the agent's turn when the answer is needs_approval.
//
// The gate knows the function and its arguments, not what the function does: whether a call only
// reads comes from the function's own contract, which iii-effect registers on the engine as
// `read_only` metadata (`readOnly: true`). A function that does not say so counts as a write. The
// account is the call's `account` argument, where the function has one.
import {
  Cache,
  Context,
  Duration,
  Effect,
  Exit,
  Layer,
  Predicate,
  Schema,
} from "effect";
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
  input: Schema.Struct({
    function_id: Schema.String,
    namespace: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    metadata: Schema.optional(
      Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))
    ),
  }),
});

/** Which functions the engine lists as only reading, looked up once per function a while. */
export class ReadOnlyMarks extends Context.Service<
  ReadOnlyMarks,
  {
    /** Whether `function_id` in `namespace` is read-only; a lookup that fails says not. */
    readonly of: (
      function_id: string,
      namespace: string | undefined
    ) => Effect.Effect<{
      readonly readOnly: boolean;
      readonly failed?: string;
    }>;
  }
>()("rules/ReadOnlyMarks") {}

// A function's contract changes only when its worker restarts with new code. Ten seconds keeps a
// stale or a forged mark short; a failed lookup is not kept at all.
const FRESH = "10 seconds";
// Between a namespace and a function id in a cache key; neither holds it.
const SEPARATOR = "\u0001";

export const readOnlyMarks = Layer.effect(
  ReadOnlyMarks,
  Effect.gen(function* buildMarks() {
    const cache = yield* Cache.makeWith(
      (key: string) => {
        const [namespace = "", function_id = ""] = key.split(SEPARATOR);
        return call(
          functionInfo,
          { function_id, ...(namespace === "" ? {} : { namespace }) },
          { timeout: "1 second" }
        ).pipe(Effect.map(({ metadata }) => metadata?.read_only === true));
      },
      {
        capacity: 1024,
        timeToLive: (exit) => (Exit.isSuccess(exit) ? FRESH : Duration.zero),
      }
    );
    return {
      of: (function_id, namespace) =>
        Cache.get(cache, `${namespace ?? ""}${SEPARATOR}${function_id}`).pipe(
          Effect.match({
            onFailure: (error) => ({ failed: error.code, readOnly: false }),
            onSuccess: (readOnly) => ({ readOnly }),
          })
        ),
    };
  })
);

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
    const marks = yield* ReadOnlyMarks;
    // Not ready fails the call: the gate denies a call whose policy cannot answer.
    const all = yield* settingsRead;
    const account = accountOf(question.args);
    // With the rules off nothing looks at what the call does: skip asking the engine.
    const mark =
      all.mode === "off"
        ? { readOnly: false }
        : yield* marks.of(question.function_id, question.namespace);
    const ruleCall: RuleCall = {
      caller: { kind: "agent", worker: HARNESS },
      facts: {
        effect: mark.readOnly ? "read" : "write",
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
        ...(mark.failed === undefined ? {} : { readOnlyLookup: mark.failed }),
      },
    });
    const decided = yield* evaluate(ruleCall, all);
    // In watch or off the rules decide nothing. The gate must then do what it does with no policy,
    // ask the person: an allow here would make it looser than having no rules at all.
    const answer =
      all.mode === "on"
        ? {
            decision: ANSWER[decided.decision],
            reason: decided.reason,
            ...(decided.rule === undefined ? {} : { rule_id: decided.rule }),
          }
        : {
            decision: "needs_approval" as const,
            reason: `the rules are ${all.mode === "off" ? "switched off" : "in watch only"}, so a person decides (${decided.reason})`,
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
