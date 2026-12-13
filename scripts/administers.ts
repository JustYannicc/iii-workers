// A write no single approval bounds (`onBehalf: "administers"`: arbitrary code with an account's
// rights, a whole system's setup, who else may use it) is never reachable through an agent, so the
// mark holds it to agent-guard's default deny list and to a `!` rule in its worker's
// iii-permissions.yaml that comes before anything allowing it. Its handler and failures are
// on-behalf.ts's to judge. Pure, so the rule is tested without a worker on disk; check-worker.ts
// reads the worker.
import { parse } from "yaml";

import type { OnBehalf } from "../packages/iii-effect/src/contract.ts";
import { matchesGlob } from "../workers/agent-guard/src/globs.ts";
import { isRecord, matches, ruleOf } from "./worker-shape.ts";

/**
 * Whether the first rule of an iii-permissions.yaml that matches `id`, as iii reads the file, denies
 * it. No rule naming it is no deny: a person reading the file has to see it refused.
 */
export const deniedFirst = (
  permissionsText: string
): ((id: string) => boolean) => {
  const policy: unknown = parse(permissionsText);
  const rules =
    isRecord(policy) && Array.isArray(policy.rules)
      ? policy.rules.map(ruleOf)
      : [];
  return (id) =>
    rules.find((rule) => rule !== undefined && matches(rule.pattern, id))
      ?.deny === true;
};

/** What breaks the administers rule in one worker. */
export const administersProblems = (worker: {
  readonly contracts: readonly {
    readonly id: string;
    readonly onBehalf?: OnBehalf | undefined;
  }[];
  /** agent-guard's default deny list. */
  readonly deny: readonly string[];
  readonly permissions: string;
}): string[] => {
  const denied = deniedFirst(worker.permissions);
  return worker.contracts
    .filter((contract) => contract.onBehalf === "administers")
    .flatMap(({ id }) => [
      ...(worker.deny.some((glob) => matchesGlob(glob, id, undefined))
        ? []
        : [
            `${id} is marked onBehalf: "administers", which is never reachable through an agent, and agent-guard's default deny list does not hold it. Fix: add "${id}" to DEFAULT_DENY in workers/agent-guard/src/settings.ts, with a comment saying why`,
          ]),
      ...(denied(id)
        ? []
        : [
            `${id} is marked onBehalf: "administers", which is never reachable through an agent, and iii-permissions.yaml does not deny it before anything allows it. Fix: add the rule "!${id}" above every rule that would match it, with a comment saying why`,
          ]),
    ]);
};
