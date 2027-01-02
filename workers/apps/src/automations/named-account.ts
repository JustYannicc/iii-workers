// Which account a step uses is for the person who confirms it to read: written in the step, never filled
// by what a run gets to see. Reads of mail and the like have a stricter rule of their own.
import type * as Schema from "effect/Schema";

import type { Facts } from "./check.ts";
import { everyStep } from "./definition.ts";
import type { Step } from "./definition.ts";
import { isPrivateRead } from "./private-reads.ts";
import { isObject, pathsIn } from "./values.ts";

const isFilled = (given: Schema.Json | undefined): boolean =>
  isObject(given) &&
  Object.entries(given).some(
    ([name, value]) =>
      (/^account(?:_id)?$/u.test(name) && pathsIn(value).length > 0) ||
      isFilled(value)
  );

const callsOf = (steps: readonly Step[]) =>
  everyStep(steps).flatMap((step) =>
    step.kind === "call" && !isPrivateRead(step.function) ? [step] : []
  );

/** The steps whose account something else than the definition would say, for a run too. */
export const filledAccounts = (steps: readonly Step[]): readonly string[] =>
  callsOf(steps).flatMap(({ id, with: given }) =>
    isFilled(given)
      ? [
          `Step ${id} takes its account from what the run reads: write the account in, as the person knows it.`,
        ]
      : []
  );

/** Those, and the ones that leave open which of several accounts they use. */
export const accountProblems = (
  steps: readonly Step[],
  facts: Facts
): readonly string[] => [
  ...filledAccounts(steps),
  ...callsOf(steps).flatMap(({ function: called, id, with: given }) =>
    facts.get(called)?.lists?.includes("account") === true &&
    (!isObject(given) || given.account === undefined)
      ? [
          `Step ${id} does not say which account it uses: write it in account, as connect::accounts::list has it.`,
        ]
      : []
  ),
];
