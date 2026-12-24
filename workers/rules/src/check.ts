// rules::check: the policy approval-gate asks for an agent's call that none of its own inline
// rules match (its `policy` setting). The same rules as the guard's, for a caller of kind agent;
// the gate holds the call in the agent's turn when the answer is needs_approval.
//
// The gate knows the function and its arguments, not what the function does: whether a call only
// reads comes from the function's own contract, which iii-effect registers on the engine as
// `read_only` metadata (`readOnly: true`). A function that does not say so counts as a write. The
// account is the call's `account` argument, where the function has one.
import { Clock, Duration, Effect, Predicate } from "effect";
import { callerIs, EvlogLogger, implement } from "iii-effect";

import { check } from "./contracts.ts";
import { Counts } from "./counts.ts";
import { evaluate } from "./evaluate.ts";
import type { Decision } from "./evaluate.ts";
import { lookAt } from "./look.ts";
import { ReadOnlyMarks } from "./marks.ts";
import { HARNESS } from "./rule.ts";
import type { RuleCall } from "./rule.ts";
import { outsideDocuments } from "./rules/index.ts";
import { settingsRead } from "./settings.ts";

const accountOf = (args: unknown) =>
  Predicate.hasProperty(args, "account") && typeof args.account === "string"
    ? args.account
    : undefined;

/** Characters nobody sees, or that turn the direction of what follows them. */
const UNSEEN = /[\p{Default_Ignorable_Code_Point}\p{Cc}\u2028\u2029\u2800]/gu;
const NAME = 60;

/** The worker whose policy this is, by the name the engine gives its connection. */
const GATE = "approval-gate";

/** The reason, led by the document's name when that is what the person decides about. */
const naming = (decided: Decision, name: string | undefined) => {
  if (name === undefined || decided.rule !== outsideDocuments.id) {
    return decided.reason;
  }
  const clean = name.replaceAll(UNSEEN, "");
  const short = clean.length > NAME ? `${clean.slice(0, NAME)}…` : clean;
  return `${JSON.stringify(short)}: ${decided.reason}`;
};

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
    // One time for everything asked of others: the gate waits for all of it together.
    const until = (yield* Clock.currentTimeMillis) + all.lookupMilliseconds;
    // With the rules off nothing looks at what the call does: skip asking the engine.
    const mark: { readonly readOnly: boolean; readonly failed?: string } =
      all.mode === "off"
        ? { readOnly: false }
        : yield* marks.of(question.function_id, question.namespace).pipe(
            Effect.timeoutOrElse({
              duration: Duration.millis(all.lookupMilliseconds),
              orElse: () =>
                Effect.succeed({ failed: "TIMEOUT", readOnly: false }),
            })
          );
    // Only the gate's question is looked up. Whoever could ask freely could try, word by word,
    // whether an address stands in somebody's conversation; anyone else hears that it was not read.
    // The gate has the session from the harness, never from the call's arguments.
    const fromGate = yield* callerIs((worker) => worker === GATE);
    const { looked, name } =
      all.mode === "off"
        ? { looked: {}, name: undefined }
        : yield* lookAt(
            question,
            all,
            { account, reads: mark.readOnly },
            {
              fromGate,
              within: Duration.millis(
                Math.max(0, until - (yield* Clock.currentTimeMillis))
              ),
            }
          );
    const ruleCall: RuleCall = {
      caller: { kind: "agent", worker: HARNESS },
      facts: {
        effect: mark.readOnly ? "read" : "write",
        ...(account === undefined ? {} : { account }),
      },
      function: question.function_id,
      input: question.args,
      looked,
    };
    // The business key: the function, the session, what the rules saw. Never the arguments.
    log.set({
      rules: {
        facts: ruleCall.facts,
        function: question.function_id,
        looked,
        mode: all.mode,
        session: question.session_id,
        ...(mark.failed === undefined ? {} : { readOnlyLookup: mark.failed }),
      },
    });
    const evaluated = yield* evaluate(ruleCall, all);
    // A judged call no rule answers: allowed when something was looked up, since a rule that is on
    // answers whatever is found. For any other call that is no answer, and the default for an
    // agent decides.
    const isJudged = question.judged === true;
    const decided: Decision =
      isJudged && evaluated.rule === undefined && Object.keys(looked).length > 0
        ? {
            ...evaluated,
            decision: "continue",
            reason:
              "looked at, and nothing was found that would tell strangers",
          }
        : evaluated;
    // In watch or off the rules decide nothing. The gate must then do what it does with no policy:
    // go on with a call it only wanted judged, and ask the person about any other. An allow there
    // would make it looser than having no rules at all.
    const isIdle = all.mode !== "on";
    const answer = isIdle
      ? {
          decision: isJudged ? ("allow" as const) : ("needs_approval" as const),
          reason: `the rules are ${all.mode === "off" ? "switched off" : "in watch only"}, so ${isJudged ? "they stop nothing" : "a person decides"} (${decided.reason})`,
        }
      : {
          decision: ANSWER[decided.decision],
          // The document's name is for the person who decides: no event carries it.
          reason: naming(decided, name),
          ...(decided.rule === undefined ? {} : { rule_id: decided.rule }),
        };
    // Anyone else could make the numbers say anything, and push out what really waits.
    if (isJudged && fromGate) {
      yield* (yield* Counts).looked(
        question,
        looked,
        answer.decision === "needs_approval"
      );
    }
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
