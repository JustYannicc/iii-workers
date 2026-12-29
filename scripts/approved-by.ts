// A backend's send, spend, physical act or deletion for good that only its hub calls
// (`approvedBy`): the person's approval is asked and spent at the hub, so the backend cannot ask
// again, and what keeps it safe is that nobody else reaches it. Its handler refuses every caller
// but the hub's worker before anything else, agents are not offered it, and the hub it names asks
// for the same mark. Workers on the engine are trusted to be what they say; the caller is the
// engine's name for it. Pure, so the rule is tested without a worker on disk; on-behalf.ts applies
// it and check-worker.ts reads the hub's worker.
import { parse } from "yaml";

import type { OnBehalf } from "../packages/iii-effect/src/contract.ts";
import { codeOnly, escape } from "./code-text.ts";
import { beforeApproval, handlersOf } from "./handler-source.ts";
import { isRecord, matches, ruleOf } from "./worker-shape.ts";

/**
 * The helpers that refuse every caller but the hub's worker, by name: messages' `fromHub`
 * (`messages/hub-only`) and home's `fromLayer` (`smart-home/backend`). iii-effect's `callerIs` only
 * answers whether the caller is allowed, so `yield* callerIs(…)` alone refuses nothing and is not
 * one of them.
 */
export const HUB_CHECKS: readonly string[] = ["fromHub", "fromLayer"];

/** A backend write as this rule reads it. */
export interface Backend {
  readonly id: string;
  /** The name `src/contracts.ts` exports it under. */
  readonly name: string;
  readonly onBehalf: OnBehalf | undefined;
  readonly approvedBy: string;
}

/** The hub function `approvedBy` names, with what its own on-behalf check found wrong. */
export interface Hub {
  readonly id: string;
  readonly onBehalf: OnBehalf | undefined;
  readonly approvedBy: string | undefined;
  /** Who calls it, when it asks nobody because no agent can. */
  readonly calledBy: string | undefined;
  readonly problems: readonly string[];
}

/** Whether `handler` asks for the person's approval itself: what its hub already did. */
const asksItself = (handler: string) =>
  /\b(?:requirePersonApproval|spend)\(/u.test(handler);

/** The problems with the hub `fn.approvedBy` names, found by check-worker.ts or not. */
const hubProblems = (fn: Backend, hub: Hub | undefined): string[] => {
  const named = `${fn.id} is approvedBy ${fn.approvedBy}`;
  if (hub === undefined) {
    return [
      `${named}, which no worker of this repository defines. Fix: name the hub function's full id, from the hub worker's src/contracts.ts`,
    ];
  }
  if (hub.approvedBy !== undefined) {
    return [
      `${named}, which is itself approvedBy ${hub.approvedBy}, so nobody asks the person. Fix: name the function that calls requirePersonApproval`,
    ];
  }
  if (hub.calledBy !== undefined) {
    return [
      `${named}, which says calledBy and so asks nobody, so there is no approval to take over. Fix: name a function that calls requirePersonApproval; a backend no agent can call either says calledBy itself instead of approvedBy`,
    ];
  }
  if (hub.onBehalf !== fn.onBehalf) {
    return [
      `${named}, which is marked ${JSON.stringify(hub.onBehalf)}, not ${JSON.stringify(fn.onBehalf)}, so the person approved something else. Fix: the same onBehalf on both`,
    ];
  }
  return hub.problems.map(
    (problem) =>
      `${named}, which does not pass its own check, so the person may never be asked: ${problem}`
  );
};

/**
 * Every rule of a backend write: each handler of it refuses every caller but the hub's worker
 * (`yield* fromHub(…)`) before anything that reaches anyone, as a spend asks first; none asks the
 * person itself; the hub exists, is marked the same and asks; and agents are not offered it.
 */
export const approvedByProblems = (
  fn: Backend,
  source: string,
  hub: Hub | undefined,
  exposed: boolean
): string[] => {
  const handlers = handlersOf(source, fn.name);
  const checks = new RegExp(`^(?:${HUB_CHECKS.map(escape).join("|")})\\(`, "u");
  const fix = `Fix: make \`yield* ${HUB_CHECKS[0]}(…)\` its handler's first statement`;
  return [
    ...(handlers.length === 0
      ? [
          `${fn.id} is approvedBy ${fn.approvedBy}, but no handler implement(${fn.name}, …) is in its source. ${fix}`,
        ]
      : []),
    ...handlers.flatMap((handler) => {
      if (asksItself(handler)) {
        return [
          `${fn.id} is approvedBy ${fn.approvedBy} and asks for the person's approval itself; the hub spent that approval, so its call here is refused. Fix: drop approvedBy and keep the approval, or drop the approval and refuse every caller but the hub`,
        ];
      }
      const wrong = beforeApproval(handler, checks, codeOnly(source));
      if (wrong === undefined) {
        return [];
      }
      let what = "it never checks its caller";
      if (wrong.kind === "swallows") {
        what = `it follows the check with \`${wrong.text}\`, which can let a refused caller go on; only .pipe(Effect.tap…(…)) may follow it`;
      } else if (wrong.kind === "acts") {
        what = `it does \`${wrong.text}\` first`;
      }
      return [
        `${fn.id} is approvedBy ${fn.approvedBy}, but its handler (implement(${fn.name}, …)) does not refuse every caller but the hub's worker first; ${what}. Only the hub has the person's approval, so any other caller would act without it. ${fix} (${HUB_CHECKS.join(", ")})`,
      ];
    }),
    ...hubProblems(fn, hub),
    ...(exposed
      ? [
          `${fn.id} is approvedBy ${fn.approvedBy}, but iii-permissions.yaml offers it to agents, past the hub's approval. Fix: \`- "!${fn.id}"\` before any rule that allows it`,
        ]
      : []),
  ];
};

/**
 * Whether a worker's iii-permissions.yaml offers `id` to agents: its first matching rule, as iii
 * reads the file, allows it. A deny, or no rule naming it, keeps agents from it without a person.
 */
export const offeredToAgents = (
  permissionsText: string
): ((id: string) => boolean) => {
  const policy: unknown = parse(permissionsText);
  const rules =
    isRecord(policy) && Array.isArray(policy.rules)
      ? policy.rules.map(ruleOf)
      : [];
  return (id) =>
    rules.find((rule) => rule !== undefined && matches(rule.pattern, id))
      ?.deny === false;
};
