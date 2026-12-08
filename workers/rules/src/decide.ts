// The guard's question, rules::decide: the same rules for a call that does not come from an
// agent (another worker, a schedule, a queued delivery, a web request), on a function that opts in
// with iii-effect's guard(). An agent's call is approval-gate's to decide, before it is made
// (rules::check is its policy); the guard leaves calls from the gate's harness alone.
import { Effect } from "effect";
import { decide, EvlogLogger, functionMatches, implement } from "iii-effect";

import { list } from "./contracts.ts";
import { evaluate, kindOf, RULES } from "./evaluate.ts";
import type { Decision } from "./evaluate.ts";
import type { RuleCall } from "./rule.ts";
import { settings, settingsRead } from "./settings.ts";

export const decideLive = implement(decide, (question) =>
  Effect.gen(function* decideHandler() {
    const log = yield* EvlogLogger;
    // The guard counts not-ready as the rules not answering.
    const all = yield* settingsRead;
    const ruleCall: RuleCall = {
      caller: {
        ...question.caller,
        kind: kindOf(question.caller, all.callerKinds),
      },
      facts: question.facts,
      function: question.function,
      input: question.input,
    };
    // The business key first: what is about to run, and who asks. Never the input.
    log.set({
      rules: {
        caller: ruleCall.caller,
        facts: ruleCall.facts,
        function: ruleCall.function,
        mode: all.mode,
      },
    });
    const { worker } = question.caller;
    const decided: Decision =
      worker !== undefined && functionMatches(all.decidedByGate, worker)
        ? {
            decision: "continue",
            evaluated: [],
            reason: `a call from ${worker}, which approval-gate decides before it is made`,
          }
        : yield* evaluate(ruleCall, all);
    log.set({
      rules: {
        decision: decided.decision,
        evaluated: decided.evaluated,
        reason: decided.reason,
        ...(decided.rule === undefined ? {} : { rule: decided.rule }),
      },
    });
    return decided;
  })
);

/** Each rule served as its own function, `rules::<id>`, answering under the current settings. */
export const rulesLive = RULES.map((rule) =>
  implement(rule.contract, (ruleCall) =>
    Effect.gen(function* ruleHandler() {
      const log = yield* EvlogLogger;
      const all = yield* settings.get;
      const answer = rule.answer(ruleCall, all);
      log.set({
        rule: {
          answer: answer.answer,
          caller: ruleCall.caller,
          function: ruleCall.function,
          id: rule.id,
        },
      });
      return answer;
    })
  )
);

export const listLive = implement(list, () =>
  Effect.gen(function* listHandler() {
    const all = yield* settings.get;
    return {
      mode: all.mode,
      rules: RULES.map((rule) => {
        const own = rule.params(all);
        return {
          examples: rule.examples.map(({ expect, says }) => ({
            answer: expect,
            says,
          })),
          function: rule.contract.id,
          functions: own.functions,
          id: rule.id,
          mode: own.mode,
          sentence: rule.sentence,
        };
      }),
      runWhenRulesAway: all.runWhenRulesAway,
      whenNoRuleApplies: all.whenNoRuleApplies,
    };
  })
);
