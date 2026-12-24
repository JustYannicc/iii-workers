// What is wrong with a definition before it is saved, in sentences an agent can act on. It reads
// what the engine knows of the functions it names; `gate.ts` says which of them ask the person.
import type * as Schema from "effect/Schema";

import { everyStep } from "./definition.ts";
import type { Condition, Definition, Step } from "./definition.ts";
import { follow, itemOf, placeOf } from "./fields.ts";
import type { Place } from "./fields.ts";
import { pathsIn } from "./values.ts";
import type { Named } from "./values.ts";

/** What a scheduled run's steps read as the event (`triggers.ts` fills them in). */
export const SCHEDULE_FIELDS = [
  "clock",
  "date",
  "dayEnds",
  "dayStarts",
  "event_id",
  "time",
] as const;

/** A function as the engine describes it, as far as a definition needs. */
export interface FunctionFacts {
  /** Only its own worker calls it: an event. */
  readonly private: boolean;
  /** The argument names it takes, when its schema says them all. */
  readonly takes?: readonly string[];
  /** The arguments it cannot do without. */
  readonly needs: readonly string[];
  /** What it answers; for an event, what it carries. */
  readonly gives?: Schema.Json;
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
    // Its line and its condition know one name more, so they are looked at with it.
    case "collect": {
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

/** What is known at a step, by name, with what its schema says of it. */
type Scope = ReadonlyMap<string, Place | undefined>;

const pathProblem = (
  step: Step,
  { optional, path }: Named,
  scope: Scope
): string | undefined => {
  const [root = "", ...keys] = path.split(".");
  if (!scope.has(root)) {
    return `Step ${step.id} uses {{${path}}}, but nothing before it is called ${root}. Known there: ${[...scope.keys()].join(", ")}.`;
  }
  const place = scope.get(root);
  const found = place === undefined ? undefined : follow(place, keys);
  return found?.kind === "missing" && !optional
    ? `Step ${step.id} uses {{${path}}}, and there is no ${found.name} there. It has ${found.has.join(", ")}. If it may be there all the same, write {{${path}?}}.`
    : undefined;
};

const nameSchema = (names: readonly string[]) =>
  placeOf({
    properties: Object.fromEntries(names.map((name) => [name, {}])),
    type: "object",
  });

/** What a step leaves behind for the ones after it. */
const resultPlace = (step: Step, facts: Facts): Place | undefined => {
  switch (step.kind) {
    case "call": {
      // One that may fail answers something else then.
      const gives =
        step.ifItFails === "goOn" ? undefined : facts.get(step.function)?.gives;
      return gives === undefined ? undefined : placeOf(gives);
    }
    case "ask": {
      return nameSchema(["answer"]);
    }
    case "think": {
      return nameSchema(Object.keys(step.answer));
    }
    case "collect": {
      return nameSchema(["count", "text"]);
    }
    case "each":
    case "if":
    case "stop": {
      return undefined;
    }
    default: {
      return step satisfies never;
    }
  }
};

const itemPlace = (list: string, scope: Scope): Place | undefined => {
  const [root = "", ...keys] = (pathsIn(list)[0]?.path ?? "").split(".");
  const place = scope.get(root);
  const found = place === undefined ? undefined : follow(place, keys);
  return found?.kind === "there" ? itemOf(found.place) : undefined;
};

/** Every `{{path}}` must lead somewhere: to a step before it, the event or its item, and a field it has. */
const pathProblems = (
  steps: readonly Step[],
  before: Scope,
  facts: Facts
): readonly string[] => {
  const scope = new Map(before);
  const problems: string[] = [];
  const look = (step: Step, texts: readonly Schema.Json[], known: Scope) => {
    for (const named of texts.flatMap(pathsIn)) {
      const problem = pathProblem(step, named, known);
      if (problem !== undefined) {
        problems.push(problem);
      }
    }
  };
  for (const step of steps) {
    look(step, textsOf(step), scope);
    if (step.kind === "if") {
      problems.push(
        ...pathProblems(step.yes, scope, facts),
        ...pathProblems(step.no ?? [], scope, facts)
      );
      // A later step may use what one way learned; a run that took the other says what is missing.
      for (const inner of everyStep([...step.yes, ...(step.no ?? [])])) {
        scope.set(inner.id, resultPlace(inner, facts));
      }
    } else if (step.kind === "each" || step.kind === "collect") {
      const inside = new Map(scope).set(step.as, itemPlace(step.list, scope));
      if (step.kind === "each") {
        problems.push(...pathProblems(step.steps, inside, facts));
      } else {
        look(step, [step.text, ...conditionTexts(step.onlyIf ?? {})], inside);
        scope.set(step.id, resultPlace(step, facts));
      }
    } else {
      scope.set(step.id, resultPlace(step, facts));
    }
  }
  return problems;
};

const eventPlace = (
  trigger: Definition["trigger"],
  facts: Facts
): Place | undefined => {
  if (trigger.kind === "schedule") {
    return nameSchema(SCHEDULE_FIELDS);
  }
  const gives =
    trigger.kind === "event" ? facts.get(trigger.event)?.gives : undefined;
  return gives === undefined ? undefined : placeOf(gives);
};

const repeated = (names: readonly string[]) => [
  ...new Set(names.filter((name, index) => names.indexOf(name) !== index)),
];

const nameProblems = (steps: readonly Step[]): readonly string[] => {
  const all = everyStep(steps);
  const names = [
    ...all.map((step) => step.id),
    ...all.flatMap((step) =>
      step.kind === "each" || step.kind === "collect" ? [step.as] : []
    ),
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
  ...pathProblems(
    definition.steps,
    new Map([["event", eventPlace(definition.trigger, facts)]]),
    facts
  ),
  ...everyStep(definition.steps).flatMap((step) =>
    step.kind === "call" ? callProblems(step, facts) : []
  ),
];
