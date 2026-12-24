// The guard's question, rules::decide: the rules for a call to a function that opts in with
// iii-effect's guard(), from another worker, a schedule, a queued delivery, a web request, or an
// agent reaching in through MCP. A call from the agent harness was decided by approval-gate before
// it was made (rules::check is its policy): a rule that refuses still refuses it, and what a rule
// would only hold goes ahead. The same holds for a call approval-gate runs itself, for a client
// outside iii's chats, after a person's yes.
import { Effect } from "effect";
import { decide, EvlogLogger, implement } from "iii-effect";

import { list } from "./contracts.ts";
import {
  callerMatches,
  evaluate,
  fallbackFor,
  kindOf,
  RULES,
} from "./evaluate.ts";
import type { Decision } from "./evaluate.ts";
import type { RuleCall } from "./rule.ts";
import { settings, settingsRead } from "./settings.ts";
import type { RulesSettings } from "./settings.ts";

/** Whether a call comes from where approval-gate decides calls before they are made. */
const decidedByGate = (
  caller: (typeof decide.input.Type)["caller"],
  all: RulesSettings
) => all.decidedByGate.some((line) => callerMatches(line, caller));

export const decideLive = implement(decide, (question) =>
  Effect.gen(function* decideHandler() {
    const log = yield* EvlogLogger;
    // The guard counts not-ready as the rules not answering.
    const all = yield* settingsRead;
    const ruleCall: RuleCall = {
      caller: {
        ...question.caller,
        kind: kindOf(question, all.callerKinds),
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
    const evaluated = yield* evaluate(ruleCall, all);
    // A call approval-gate has decided: a deny still refuses it, what would be held goes ahead,
    // because the gate asked a person before the call was made. A continue stays as it is, with
    // the rule that gave it: a function that runs only on one rule's continue reads that rule.
    const approved = ruleCall.caller.kind === "approved";
    const decided: Decision =
      (approved || decidedByGate(question.caller, all)) &&
      evaluated.decision === "hold"
        ? {
            decision: "continue",
            evaluated: evaluated.evaluated,
            reason: `${approved ? "a person approved this call in approval-gate, which runs it" : "approval-gate decided this agent call before it was made"} (the rules alone would say ${evaluated.decision}: ${evaluated.reason})`,
          }
        : evaluated;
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
    // The stored settings, not the defaults a fresh start would show.
    const all = yield* settingsRead;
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
      whenNoRuleApplies: {
        ...all.whenNoRuleApplies,
        // What it comes to, set or not.
        approved: fallbackFor("approved", all.whenNoRuleApplies).answer,
      },
    };
  })
);
