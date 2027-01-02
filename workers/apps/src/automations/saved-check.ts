// Whether what is saved still fits the functions it calls: a definition is held to them when it is saved,
// and a function can change after that. By the names of the arguments alone, at the top of each step's.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { misfitOf } from "./check.ts";
import type { Facts } from "./check.ts";
import { checkAutomations } from "./contracts.ts";
import type { Automation } from "./contracts.ts";
import { everyStep } from "./definition.ts";
import { readFacts } from "./facts.ts";
import { Store } from "./store.ts";

type Answer = typeof checkAutomations.output.Type;
type Misfit = Answer["steps"][number];
/** Steps as they are saved, or as a run under way keeps them. */
interface Kept extends Pick<Misfit, "automation" | "on" | "underWay"> {
  readonly steps: Automation["steps"];
}

const callsIn = (steps: Automation["steps"]) =>
  everyStep(steps).filter((step) => step.kind === "call");

const misfitsOf = (
  { steps, ...where }: Kept,
  facts: Facts
): readonly Misfit[] =>
  callsIn(steps).flatMap((step) => {
    const known = facts.get(step.function);
    if (known?.lists === undefined) {
      return [];
    }
    const misfit = misfitOf(step, known.needs, known.lists);
    return misfit.missing.length + misfit.notListed.length === 0
      ? []
      : [{ ...where, ...misfit, function: step.function, step: step.id }];
  });

type Unjudged = Answer["unjudged"][number];
const unjudgedOf = (
  functions: readonly string[],
  facts: Facts
): readonly Unjudged[] =>
  functions.flatMap((id): readonly Unjudged[] => {
    const known = facts.get(id);
    if (known === undefined) {
      return [{ function: id, why: "not_there" }];
    }
    return known.lists === undefined
      ? [{ function: id, why: "lists_none" }]
      : [];
  });

export const checkLive = implement(checkAutomations, () =>
  Effect.gen(function* check() {
    const store = yield* Store;
    const automations = (yield* store.automations).filter(
      ({ removed }) => !removed
    );
    const runs = yield* Effect.forEach(
      automations,
      ({ id, on }) =>
        store.live(id).pipe(
          Effect.map((live) =>
            live.map((run) => ({
              automation: id,
              on,
              steps: run.steps,
              underWay: true as const,
            }))
          )
        ),
      { concurrency: 10 }
    ).pipe(Effect.map((each) => each.flat()));
    const kept: readonly Kept[] = [
      ...automations.map(({ id, on, steps }) => ({
        automation: id,
        on,
        steps,
      })),
      ...runs,
    ];
    const functions = [
      ...new Set(
        kept.flatMap(({ steps }) => callsIn(steps).map((step) => step.function))
      ),
    ].toSorted();
    const facts = yield* readFacts(functions);
    const answer = {
      automations: automations.length,
      runs: runs.length,
      steps: kept.flatMap((each) => misfitsOf(each, facts)),
      unjudged: unjudgedOf(functions, facts),
    };
    (yield* EvlogLogger).set({
      saved: {
        automations: answer.automations,
        misfits: answer.steps.length,
        runs: answer.runs,
        unjudged: answer.unjudged.length,
      },
    });
    return answer;
  })
);
