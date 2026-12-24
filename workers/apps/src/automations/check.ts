// What is wrong with a definition before it is saved, in sentences an agent can act on. It reads
// what the engine knows of the functions it names; `functions.ts` asks the engine's rules which of them the person is asked about.
import type * as Schema from "effect/Schema";

import { everyStep } from "./definition.ts";
import type { Condition, Definition, Step } from "./definition.ts";
import { follow, itemOf, placeOf } from "./fields.ts";
import type { Place } from "./fields.ts";
import { isList, isObject, isOnePath, pathsIn } from "./values.ts";
import type { Named } from "./values.ts";
import { saysWhere } from "./where.ts";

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

const rootOf = (path: string) => path.split(".")[0] ?? "";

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

/**
 * Workers whose events no automation may start from. They carry what passes between the person, their
 * agents and iii itself: every chat's messages, stored values, settings, secrets' names, held calls.
 * iii gives an agent none of them, and an automation is written by one. Times have a trigger of
 * their own, and this worker's own event would start automations from automations.
 */
const CLOSED = new Set([
  "ade",
  "agent-guard",
  "approval",
  "approval-gate",
  "apps",
  "auth",
  "bridge",
  "capture",
  "client-auth",
  "code-runner",
  "coder",
  "compose",
  "configuration",
  "context",
  "cron",
  "directory",
  "engine",
  "events",
  "harness",
  "http",
  "iii",
  "inbox",
  "judge",
  "mcp",
  "mcp-client",
  "mcp-server",
  "memory",
  "observability",
  "onepassword",
  "provider",
  "publish",
  "queue",
  "rbac-proxy",
  "router",
  "rules",
  "secrets",
  "session",
  "shell",
  "state",
  "stream",
  "web-sessions",
  "workflow",
]);

export const isClosed = (event: string): boolean =>
  CLOSED.has(event.split("::")[0] ?? "");

const eventProblems = (
  trigger: Definition["trigger"],
  facts: Facts
): readonly string[] => {
  if (trigger.kind !== "event") {
    return [];
  }
  if (isClosed(trigger.event)) {
    return [
      `${trigger.event} is part of iii itself, and no automation may watch it. For set times use a schedule trigger.`,
    ];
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

const TESTS = ["above", "below", "contains", "exists", "is", "isNot"] as const;

/** A condition that tests nothing would hold for everything. */
const conditionProblems = (
  step: Step,
  condition: Condition
): readonly string[] => {
  const tests = TESTS.filter((test) => condition[test] !== undefined);
  const groups = [condition.all, condition.any].filter(
    (group) => group !== undefined
  );
  const inner = groups.flat();
  const single = groups.length === 0 && condition.value !== undefined;
  const right = single
    ? tests.length > 0
    : groups.length === 1 &&
      inner.length > 0 &&
      tests.length === 0 &&
      condition.value === undefined;
  return right
    ? inner.flatMap((each) => conditionProblems(step, each))
    : [
        `Step ${step.id}: a condition is either value with at least one of ${TESTS.join(", ")}, or all or any with conditions in it.`,
      ];
};

/** The longest an option of the harness's question card may be. */
const LONGEST_OPTION = 80;

const wordingProblems = (step: Step): readonly string[] => {
  const blank = step.title.trim() === "" || /[\n\r]/u.test(step.title);
  const problems = blank
    ? [`Step ${step.id}: its title is one line of words.`]
    : [];
  if (step.kind !== "ask") {
    return problems;
  }
  const options = step.options.map((option) => option.trim());
  const fits =
    new Set(options).size === options.length &&
    options.every(
      (option) =>
        option !== "" &&
        option.length <= LONGEST_OPTION &&
        !/[\n\r]/u.test(option) &&
        pathsIn(option).length === 0
    );
  return [
    ...problems,
    ...(step.question.trim() === ""
      ? [`Step ${step.id}: its question is empty.`]
      : []),
    ...(fits
      ? []
      : [
          `Step ${step.id}: its options are different from each other, one line of at most ${LONGEST_OPTION} characters each, with no {{…}} in them.`,
        ]),
  ];
};

const listProblems = (step: Step): readonly string[] =>
  (step.kind === "each" || step.kind === "collect") && !isOnePath(step.list)
    ? [
        `Step ${step.id}: list is exactly one {{path}}, such as {{found.items}}.`,
      ]
    : [];

const conditionsOf = (step: Step): readonly Condition[] => {
  if (step.kind === "if") {
    return [step.when];
  }
  return step.kind === "collect" && step.onlyIf !== undefined
    ? [step.onlyIf]
    : [];
};

/** The paths a call uses to say where something goes. */
const wherePaths = (value: Schema.Json, isWhere = false): readonly Named[] => {
  if (isList(value)) {
    return value.flatMap((item) => wherePaths(item, isWhere));
  }
  if (isObject(value)) {
    return Object.entries(value).flatMap(([name, item]) =>
      wherePaths(item, isWhere || saysWhere(name))
    );
  }
  return isWhere ? pathsIn(value) : [];
};

/**
 * A model that read a stranger's text may answer what that text wants, so its answer never says where
 * something goes: neither a think step's own, nor an item or a text made from one.
 */
const recipientProblems = (steps: readonly Step[]): readonly string[] => {
  const fromModel = new Set<string>();
  const problems: string[] = [];
  for (const step of everyStep(steps)) {
    if (step.kind === "think") {
      fromModel.add(step.id);
    } else if (step.kind === "each" || step.kind === "collect") {
      const texts = step.kind === "each" ? step.list : [step.list, step.text];
      if (pathsIn(texts).some(({ path }) => fromModel.has(rootOf(path)))) {
        fromModel.add(step.as);
        fromModel.add(step.id);
      }
    } else if (step.kind === "call") {
      problems.push(
        ...wherePaths(step.with ?? {})
          .filter(({ path }) => fromModel.has(rootOf(path)))
          .map(
            ({ path }) =>
              `Step ${step.id} takes where it goes from {{${path}}}, a model's answer. A stranger's text could steer that: write the address in, or take it from the event or from what a function answered.`
          )
      );
    }
  }
  return problems;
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
  ...recipientProblems(definition.steps),
  ...everyStep(definition.steps).flatMap((step) => [
    ...wordingProblems(step),
    ...listProblems(step),
    ...conditionsOf(step).flatMap((each) => conditionProblems(step, each)),
    ...(step.kind === "call" ? callProblems(step, facts) : []),
  ]),
];

/** Whether what starts it does not say when it happened, so older changes cannot be told from new ones. */
export const mayBeOlder = (
  { trigger }: Pick<Definition, "trigger">,
  facts: ReadonlyMap<string, FunctionFacts>
): boolean =>
  trigger.kind === "event" &&
  follow(placeOf(facts.get(trigger.event)?.gives ?? {}), ["at"]).kind !==
    "there";
