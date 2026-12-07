// How the rules answer one call: every rule that looks at the function answers, the strictest
// answer that counts wins (deny, then hold, then continue), and when none answers, the fallback
// for that kind of caller decides. Order plays no part, and no rule can lift another's deny.
import { Effect } from "effect";
import {
  call,
  decide,
  EvlogLogger,
  functionMatches,
  implement,
  RulesNotReady,
} from "iii-effect";

import { list } from "./contracts.ts";
import { skips, WHO } from "./rule.ts";
import type {
  BaseParams,
  CallerKind,
  Example,
  RuleAnswer,
  RuleCall,
  RuleContract,
} from "./rule.ts";
import { heldAccountWrites, neverRun } from "./rules/index.ts";
import { settings } from "./settings.ts";
import type { RulesSettings } from "./settings.ts";

type Decision = typeof decide.output.Type;
type Caller = (typeof decide.input.Type)["caller"];

/** A rule with the part of the settings that is its own. */
interface Bound {
  readonly id: string;
  readonly sentence: string;
  readonly contract: RuleContract;
  readonly params: (all: RulesSettings) => BaseParams;
  /** The rule's answer to `call` under `all`, without asking through the engine. */
  readonly answer: (call: RuleCall, all: RulesSettings) => RuleAnswer;
  readonly examples: readonly Pick<Example<unknown>, "says" | "expect">[];
}

const bind = <P extends BaseParams>(
  rule: Pick<Bound, "id" | "sentence" | "contract"> & {
    readonly decide: (call: RuleCall, params: P) => RuleAnswer;
    readonly examples: readonly Pick<Example<P>, "says" | "expect">[];
  },
  params: (all: RulesSettings) => P
): Bound => ({
  answer: (ruleCall, all) => {
    const own = params(all);
    // A rule that does not look at the function has nothing to say about it.
    return functionMatches(own.functions, ruleCall.function)
      ? rule.decide(ruleCall, own)
      : skips;
  },
  contract: rule.contract,
  examples: rule.examples,
  id: rule.id,
  params,
  sentence: rule.sentence,
});

/** Every rule, each with its settings. */
export const RULES: readonly Bound[] = [
  bind(neverRun, (all) => all.rules["never-run"]),
  bind(heldAccountWrites, (all) => all.rules["held-account-writes"]),
];

/** The kind of caller, by the first line of `callerKinds` that matches its names. */
export const kindOf = (
  caller: Caller,
  lines: RulesSettings["callerKinds"]
): CallerKind => {
  const { worker } = caller;
  if (worker === undefined || worker === "") {
    return "unidentified";
  }
  const line = lines.find(
    (each) =>
      functionMatches([each.worker], worker) &&
      (each.function === undefined ||
        (caller.function !== undefined &&
          functionMatches([each.function], caller.function)))
  );
  return line?.kind ?? "unknown";
};

interface Heard {
  readonly rule: Bound;
  readonly mode: BaseParams["mode"];
  readonly answer: RuleAnswer;
  /** The rule could not answer; its deny is a safety, not what its sentence says. */
  readonly failed: boolean;
}

const STRICTNESS = ["deny", "hold", "continue"] as const;

const DONE = {
  continue: "goes ahead",
  deny: "is refused",
  hold: "is stopped for a person",
} as const;

/** Why the default decided, as the caller and the person read it. */
const defaultReason = (kind: CallerKind, answer: keyof typeof DONE) =>
  kind === "unidentified" && answer === "deny"
    ? "the engine has not named the caller yet; try again in a moment"
    : `no rule answers this call, and a call from ${WHO[kind]} that no rule answers ${DONE[answer]} (whenNoRuleApplies.${kind})`;

/** The strictest answer that counts, else the fallback for the kind of caller; `mode` last. */
export const combine = (
  heard: readonly Heard[],
  kind: CallerKind,
  all: RulesSettings
): Decision => {
  const evaluated = heard.map(
    ({ answer, mode, rule }) =>
      `${rule.id}:${answer.answer}${mode === "watch" ? " (watch only)" : ""}`
  );
  const counting = heard.filter(({ mode }) => mode === "on");
  const [winner] = STRICTNESS.flatMap((decision) => {
    const found = counting.find((each) => each.answer.answer === decision);
    return found === undefined ? [] : [{ decision, found }];
  });
  const fallback = all.whenNoRuleApplies[kind];
  const decided: Decision =
    winner === undefined
      ? { decision: fallback, evaluated, reason: defaultReason(kind, fallback) }
      : {
          decision: winner.decision,
          evaluated,
          reason: winner.found.answer.reason,
          rule: winner.found.rule.id,
          // A rule that failed is named, but its sentence is not what refused the call.
          ...(winner.found.failed
            ? {}
            : { sentence: winner.found.rule.sentence }),
        };
  if (all.mode === "watch" && decided.decision !== "continue") {
    return {
      decision: "continue",
      evaluated,
      reason: `watch only: would have answered ${decided.decision} (${decided.reason})`,
      ...(decided.rule === undefined ? {} : { rule: decided.rule }),
    };
  }
  return decided;
};

export const decideLive = implement(decide, (question) =>
  Effect.gen(function* decideHandler() {
    const log = yield* EvlogLogger;
    // Until the stored settings are read, the defaults would answer: looser than what a person
    // set. The guard counts this as the rules not answering.
    if (!(yield* settings.loaded)) {
      return yield* new RulesNotReady({
        reason: "the rules have not read their settings since they started",
      });
    }
    const all = yield* settings.get;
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
    if (all.mode === "off") {
      const off: Decision = {
        decision: "continue",
        evaluated: [],
        reason: "the rules are switched off",
      };
      log.set({ rules: { decision: off.decision } });
      return off;
    }
    const asked = RULES.flatMap((rule) => {
      const own = rule.params(all);
      return own.mode !== "off" &&
        functionMatches(own.functions, question.function)
        ? [{ mode: own.mode, rule }]
        : [];
    });
    // Each rule is a function of this worker: the call runs in this process.
    const heard = yield* Effect.forEach(
      asked,
      ({ mode, rule }) =>
        call(rule.contract, ruleCall, { timeout: "1 second" }).pipe(
          Effect.match({
            // A rule that cannot answer counts as a deny: the call does not run on a guess.
            onFailure: (error) => ({
              answer: {
                answer: "deny" as const,
                reason: `the rule ${rule.id} could not answer (${error.code}), so the call is refused to be safe; try again`,
              },
              failed: true,
              mode,
              rule,
            }),
            onSuccess: (answer) => ({ answer, failed: false, mode, rule }),
          })
        ),
      { concurrency: "unbounded" }
    );
    const decided = combine(heard, ruleCall.caller.kind, all);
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
