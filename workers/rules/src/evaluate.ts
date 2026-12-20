// How the rules answer one call, whoever asks it (the guard through rules::decide, approval-gate
// through rules::check): every rule that looks at the function answers, the strictest answer that
// counts wins (deny, then hold, then continue), and when none answers, the default for that kind
// of caller decides. Order plays no part, and no rule can lift another's deny.
import { Effect } from "effect";
import { call, functionMatches } from "iii-effect";
import type { decide } from "iii-effect";

import { skips, WHO } from "./rule.ts";
import type {
  BaseParams,
  CallerKind,
  Example,
  RuleAnswer,
  RuleCall,
  RuleContract,
} from "./rule.ts";
import {
  heldAccountWrites,
  neverRun,
  playsFromOwnStorage,
  readsGoAhead,
} from "./rules/index.ts";
import type { RulesSettings } from "./settings.ts";

export type Decision = typeof decide.output.Type;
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
  bind(readsGoAhead, (all) => all.rules["reads-go-ahead"]),
  bind(playsFromOwnStorage, (all) => all.rules["plays-from-own-storage"]),
];

/** The kind of caller, by the first line of `callerKinds` that matches its names. */
/** Whether a settings line naming a worker, and maybe the function it calls from, fits a caller. */
export const callerMatches = (
  line: { readonly worker: string; readonly function?: string | undefined },
  caller: Caller
): boolean =>
  caller.worker !== undefined &&
  functionMatches([line.worker], caller.worker) &&
  (line.function === undefined ||
    (caller.function !== undefined &&
      functionMatches([line.function], caller.function)));

export const kindOf = (
  caller: Caller,
  lines: RulesSettings["callerKinds"]
): CallerKind => {
  if (caller.worker === undefined || caller.worker === "") {
    return "unidentified";
  }
  return lines.find((each) => callerMatches(each, caller))?.kind ?? "unknown";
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
const combine = (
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
  // The rule that would have refused is named in the reason, not as the rule that decided: a
  // function that runs only on one rule's continue must not take this continue for that rule's.
  if (all.mode === "watch" && decided.decision !== "continue") {
    return {
      decision: "continue",
      evaluated,
      reason: `watch only: would have answered ${decided.decision}${decided.rule === undefined ? "" : ` by the rule ${decided.rule}`} (${decided.reason})`,
    };
  }
  return decided;
};

/**
 * The rules' answer to one call under `all`: every rule that looks at its function asked as its own
 * function of this worker (in this process), then combined. The rules switched off answer continue.
 */
export const evaluate = (ruleCall: RuleCall, all: RulesSettings) =>
  Effect.gen(function* evaluateCall() {
    if (all.mode === "off") {
      const off: Decision = {
        decision: "continue",
        evaluated: [],
        reason: "the rules are switched off",
      };
      return off;
    }
    const asked = RULES.flatMap((rule) => {
      const own = rule.params(all);
      return own.mode !== "off" &&
        functionMatches(own.functions, ruleCall.function)
        ? [{ mode: own.mode, rule }]
        : [];
    });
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
    return combine(heard, ruleCall.caller.kind, all);
  });
