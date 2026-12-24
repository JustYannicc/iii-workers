// What is wrong with a definition before it is saved, in sentences an agent can act on. It reads
// what the engine knows of the functions it names; `gate.ts` says which of them ask the person.
import type * as Schema from "effect/Schema";

import { everyStep } from "./definition.ts";
import type { Condition, Definition, Step } from "./definition.ts";
import { pathsIn } from "./values.ts";

/** A function as the engine describes it, as far as a definition needs. */
export interface FunctionFacts {
  /** Only its own worker calls it: an event. */
  readonly private: boolean;
  /** The argument names it takes, when its schema says them all. */
  readonly takes?: readonly string[];
  /** The arguments it cannot do without. */
  readonly needs: readonly string[];
}

export type Facts = ReadonlyMap<string, FunctionFacts>;

const conditionTexts = (condition: Condition): readonly Schema.Json[] => [
  condition.value ?? null,
  condition.is ?? null,
  condition.isNot ?? null,
  condition.contains ?? null,
  ...(condition.all ?? []).flatMap(conditionTexts),
  ...(condition.any ?? []).flatMap(conditionTexts),
];

const textsOf = (step: Step): readonly Schema.Json[] => {
  switch (step.kind) {
    case "call": {
      return [step.with ?? {}];
    }
    case "ask": {
      return [step.question, ...step.options];
    }
    case "think": {
      return [step.prompt];
    }
    case "if": {
      return conditionTexts(step.when);
    }
    case "each": {
      return [step.list];
    }
    case "stop": {
      return [];
    }
    default: {
      return step satisfies never;
    }
  }
};

const rootOf = (path: string) => path.split(".")[0] ?? "";

/** Every `{{name…}}` a step uses must be known by then: a step before it, `event`, or its item. */
const unknownNames = (
  steps: readonly Step[],
  before: ReadonlySet<string>
): readonly string[] => {
  const known = new Set(before);
  const problems: string[] = [];
  for (const step of steps) {
    for (const path of textsOf(step).flatMap(pathsIn)) {
      if (!known.has(rootOf(path))) {
        problems.push(
          `Step ${step.id} uses {{${path}}}, but nothing before it is called ${rootOf(path)}. Known there: ${[...known].join(", ")}.`
        );
      }
    }
    if (step.kind === "if") {
      problems.push(
        ...unknownNames(step.yes, known),
        ...unknownNames(step.no ?? [], known)
      );
      // A later step may use what one way learned; a run that took the other says what is missing.
      for (const inner of everyStep([...step.yes, ...(step.no ?? [])])) {
        known.add(inner.id);
      }
    } else if (step.kind === "each") {
      problems.push(...unknownNames(step.steps, new Set([...known, step.as])));
    } else {
      known.add(step.id);
    }
  }
  return problems;
};

const repeated = (names: readonly string[]) => [
  ...new Set(names.filter((name, index) => names.indexOf(name) !== index)),
];

const nameProblems = (steps: readonly Step[]): readonly string[] => {
  const all = everyStep(steps);
  const names = [
    ...all.map((step) => step.id),
    ...all.flatMap((step) => (step.kind === "each" ? [step.as] : [])),
  ];
  return [
    ...repeated(names).map(
      (name) => `The name ${name} is used twice: give every step its own.`
    ),
    ...(names.includes("event")
      ? ["event is what started the run: give the step another id."]
      : []),
  ];
};

const callProblems = (
  step: Extract<Step, { kind: "call" }>,
  facts: Facts
): readonly string[] => {
  const known = facts.get(step.function);
  if (known === undefined) {
    return [
      `Step ${step.id} calls ${step.function}, which is not on this engine. Look the id up with engine::functions::list.`,
    ];
  }
  if (known.private) {
    return [
      `Step ${step.id} calls ${step.function}, an event: only its own worker raises it.`,
    ];
  }
  const given = Object.keys(step.with ?? {});
  const missing = known.needs.filter((name) => !given.includes(name));
  const { takes } = known;
  const extra =
    takes === undefined ? [] : given.filter((name) => !takes.includes(name));
  return [
    ...(missing.length > 0
      ? [`Step ${step.id}: ${step.function} also needs ${missing.join(", ")}.`]
      : []),
    ...(extra.length > 0
      ? [
          `Step ${step.id}: ${step.function} takes no ${extra.join(", ")}. It takes ${(takes ?? []).join(", ")}.`,
        ]
      : []),
  ];
};

const eventProblems = (
  trigger: Definition["trigger"],
  facts: Facts
): readonly string[] => {
  if (trigger.kind !== "event") {
    return [];
  }
  const known = facts.get(trigger.event);
  if (known === undefined) {
    return [
      `${trigger.event} is not on this engine. Events are the private functions engine::functions::list shows.`,
    ];
  }
  if (!known.private) {
    return [
      `${trigger.event} is not an event but a function anybody can call: watching it would show this automation other people's calls.`,
    ];
  }
  const { takes } = known;
  return takes === undefined
    ? []
    : Object.keys(trigger.where ?? {})
        .filter((name) => !takes.includes(name))
        .map(
          (name) =>
            `${trigger.event} has no field ${name}. It has ${takes.join(", ")}.`
        );
};

/** The functions a definition names: the ones to ask the engine about. */
export const namedFunctions = (definition: Definition): readonly string[] => [
  ...new Set([
    ...(definition.trigger.kind === "event" ? [definition.trigger.event] : []),
    ...everyStep(definition.steps).flatMap((step) =>
      step.kind === "call" ? [step.function] : []
    ),
  ]),
];

/** Everything wrong with it, or an empty list. */
export const problemsOf = (
  definition: Definition,
  facts: Facts
): readonly string[] => [
  ...eventProblems(definition.trigger, facts),
  ...nameProblems(definition.steps),
  ...unknownNames(definition.steps, new Set(["event"])),
  ...everyStep(definition.steps).flatMap((step) =>
    step.kind === "call" ? callProblems(step, facts) : []
  ),
];
