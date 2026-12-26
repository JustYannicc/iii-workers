// What is wrong with a definition before it is saved, in sentences an agent can act on. It reads
// what the engine knows of the functions it names; `functions.ts` asks the engine's rules which of them the person is asked about.
import * as Predicate from "effect/Predicate";
import type * as Schema from "effect/Schema";

import { everyStep, MOST_STEPS } from "./definition.ts";
import type { Condition, Definition, Step } from "./definition.ts";
import { follow, itemOf, placeOf } from "./fields.ts";
import type { Place } from "./fields.ts";
import { hasHalfLink } from "./links.ts";
import { isNamed } from "./names.ts";
import { NOTIFY, START_CHAT, TELL, THINK } from "./next.ts";
import { isList, isObject, isOnePath, pathsIn, unreadIn } from "./values.ts";
import type { Named } from "./values.ts";
import { saysPlace, saysWhere } from "./where.ts";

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
  /** The argument names its schema says, whether or not it takes others as well. */
  readonly lists?: readonly string[];
  /** The arguments it cannot do without. */
  readonly needs: readonly string[];
  /** It says itself that it changes nothing. */
  readonly onlyReads?: boolean;
  /** It says itself that it sends only to the person whose engine this is. */
  readonly tellsPerson?: boolean;
  /** It says itself that it changes only the person's own things and reaches nobody. */
  readonly staysWithPerson?: boolean;
  /** What it must be told to be watched at all, such as which table. */
  readonly watchedWith?: readonly string[];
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
      return [step.prompt, step.answer];
    }
    case "chat": {
      return [step.about];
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
    case "chat": {
      return nameSchema(["started"]);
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

/** The steps whose results a run knows after `steps`: what `each` learns stays inside it. */
const learnedIn = (steps: readonly Step[]): readonly Step[] =>
  steps.flatMap((step) => {
    if (step.kind === "if") {
      return learnedIn([...step.yes, ...(step.no ?? [])]);
    }
    return step.kind === "each" || step.kind === "stop" ? [] : [step];
  });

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
      for (const inner of learnedIn([step])) {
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

const SAID = new Set(["body", "link", "title", "urgency"]);
const URGENCIES = ["low", "normal", "urgent"];

/** A message to the person goes out as written here or not at all, so what would be dropped is said. */
export const tellProblems = ({
  id,
  with: given = {},
}: Extract<Step, { kind: "call" }>): readonly string[] => {
  const others = Object.keys(given).filter((name) => !SAID.has(name));
  const { link, urgency } = given;
  return [
    ...(others.length === 0
      ? []
      : [
          `Step ${id} gives ${NOTIFY} ${others.join(", ")}: a message of an automation has a title and a body, and may have a link and an urgency.`,
        ]),
    ...(link === undefined || (Predicate.isString(link) && !link.includes("{{"))
      ? []
      : [
          `Step ${id} fills in the link of its message: write the whole link, so that no text from outside chooses it.`,
        ]),
    ...(urgency === undefined || URGENCIES.some((one) => one === urgency)
      ? []
      : [`Step ${id} has an urgency that is none of ${URGENCIES.join(", ")}.`]),
  ];
};

type CallStep = Extract<Step, { kind: "call" }>;

/** The arguments a step does not give though its function needs them, and those that are not `listed`. */
export const misfitOf = (
  step: CallStep,
  needs: readonly string[],
  listed: readonly string[] | undefined
) => {
  const given = Object.keys(step.with ?? {});
  return {
    missing: needs.filter((name) => !given.includes(name)),
    notListed:
      listed === undefined
        ? []
        : given.filter((name) => !listed.includes(name)),
  };
};

const callProblems = (step: CallStep, facts: Facts): readonly string[] => {
  if (step.function === THINK) {
    return [`Step ${step.id} calls ${THINK}: write it as a think step.`];
  }
  if (step.function === START_CHAT) {
    return [`Step ${step.id} calls ${START_CHAT}: write it as a chat step.`];
  }
  if (step.function === TELL) {
    return [
      `Step ${step.id} calls ${TELL}: write ${NOTIFY}, a run does the rest.`,
    ];
  }
  const known = facts.get(step.function);
  if (known?.tellsPerson === true && step.function !== NOTIFY) {
    return [
      `Step ${step.id} reaches the person past ${NOTIFY}: write ${NOTIFY}, which says whose message it is.`,
    ];
  }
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
  const { takes } = known;
  const { missing, notListed: extra } = misfitOf(step, known.needs, takes);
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
 * agents, their screen and iii itself: every chat's messages, what is dictated, the pages a browser
 * opens, stored values, settings, held calls. iii gives an agent none of them, and an automation is
 * written by one. Times have a trigger of their own, and this worker's own event would start
 * automations from automations. A new worker of that kind belongs here.
 */
const CLOSED = new Set([
  "a2ui",
  "acp-client",
  "ade",
  "agent-guard",
  "approval",
  "approval-gate",
  "apps",
  "auth",
  "bridge",
  "browser",
  "canvas",
  "capture",
  "claude",
  "claude-code",
  "client-auth",
  "code-runner",
  "coder",
  "codex",
  "compose",
  "computer",
  "configuration",
  "connect",
  "context",
  "cron",
  "cursor",
  "database",
  "devin",
  "directory",
  "egress",
  "engine",
  "eval",
  "events",
  "fp",
  "gateway",
  "grok",
  "harness",
  "hermes",
  "http",
  "ide",
  "iii",
  "iii-cloud",
  "inbox",
  "ios-simulator",
  "judge",
  "lsp",
  "mcp",
  "mcp-client",
  "mcp-server",
  "memory",
  "mesh",
  "observability",
  "onepassword",
  "opencode",
  "pi",
  "provider",
  "publish",
  "queue",
  "quick-tunnel",
  "rbac-proxy",
  "router",
  "rules",
  "sandbox",
  "sandbox-code-runner",
  "secrets",
  "sentinel",
  "session",
  "shell",
  "state",
  "storage",
  "stream",
  "system",
  "tailscale",
  "tmux",
  "tunnel",
  "ui-runtime",
  "voice",
  "web-sessions",
  "workflow",
]);
/** iii's families of workers, such as judge-typesafe. */
const CLOSED_FAMILY = /^(?:judge|memory|provider)-/u;
/** What a worker of any kind hears of its own settings and secrets. */
const CLOSED_NAME =
  /::on[-_](?:config|configuration|options|secret|secrets|settings)(?:[-_]|$)/u;

/** One that carries what an agent's calls answered, and one that is only news of an account. */
const CLOSED_EVENTS = new Set(["github::on-called"]);
const OPEN_EVENTS = new Set(["connect::accounts::on-changed"]);

export const isClosed = (event: string): boolean => {
  // A worker of another namespace is written with it: `laptop/shell::…`.
  const id = event.replace(/^[^:/]*\//u, "");
  const worker = id.split("::")[0] ?? "";
  if (OPEN_EVENTS.has(id)) {
    return false;
  }
  return (
    CLOSED_EVENTS.has(id) ||
    CLOSED.has(worker) ||
    CLOSED_FAMILY.test(worker) ||
    CLOSED_NAME.test(event)
  );
};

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
  const { takes, watchedWith = [] } = known;
  if (watchedWith.length > 0) {
    return [
      `${trigger.event} is only watched with ${watchedWith.join(", ")}, which an automation cannot give. Take another event, or a schedule that looks.`,
    ];
  }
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

/** Everything a step fills in, with what only its items know. */
const filledIn = (step: Step): readonly Schema.Json[] =>
  step.kind === "collect"
    ? [step.list, step.text, ...conditionTexts(step.onlyIf ?? {})]
    : textsOf(step);

const unreadProblems = (step: Step): readonly string[] =>
  filledIn(step)
    .flatMap(unreadIn)
    .map(
      (inside) =>
        `Step ${step.id}: {{${inside.trim().slice(0, 40)}}} is no path. Write {{path}}, {{path?}}, {{path|date}} or {{path|time}}.`
    );

const linkProblems = (step: Step): readonly string[] =>
  step.kind !== "think" &&
  step.kind !== "chat" &&
  filledIn(step).some((text) => hasHalfLink(text))
    ? [
        `Step ${step.id} has a link whose host a run could change unseen: write the host in, and put a {{path}} only after it, or let the whole link be one {{path}}.`,
      ]
    : [];

/** Its task is the automation's own words: a text from outside would be one the agent follows. */
const taskProblems = (step: Step): readonly string[] =>
  step.kind === "chat" && (step.task.includes("{{") || step.task.trim() === "")
    ? [
        `Step ${step.id}: its task is written out, with no {{…}} in it. What the chat is about goes into about.`,
      ]
    : [];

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

/** The paths in the arguments whose name `isWhere` picks, and in all that is inside them. */
const pathsWhere = (
  value: Schema.Json,
  isWhere: (name: string) => boolean,
  isIn = false
): readonly Named[] => {
  if (isList(value)) {
    return value.flatMap((item) => pathsWhere(item, isWhere, isIn));
  }
  if (isObject(value)) {
    return Object.entries(value).flatMap(([name, item]) =>
      pathsWhere(item, isWhere, isIn || isWhere(name))
    );
  }
  return isIn ? pathsIn(value) : [];
};

const STARTS_ANOTHER = "apps::automations::run";
const SAVES_ANOTHER = "apps::automations::save";

/** The paths in a call that let a model's answer say where something goes, or which arguments there are. */
const steering = (
  { function: called, with: given = {} }: Extract<Step, { kind: "call" }>,
  facts: Facts
): readonly Named[] => {
  if (called === STARTS_ANOTHER) {
    // Which one starts, and what it takes for its event: there a check here sees no names.
    return pathsIn(given);
  }
  const whole = pathsIn(given).filter(({ path }) => !path.includes("."));
  // What reaches nobody may keep an address a model read, such as a new contact's; what it opens or
  // connects to is never a model's to say.
  const isWhere =
    facts.get(called)?.staysWithPerson === true && called !== SAVES_ANOTHER
      ? saysPlace
      : saysWhere;
  return [...whole, ...pathsWhere(given, isWhere)];
};

/**
 * A model that read a stranger's text may answer what that text wants, so its answer never says where
 * something goes: neither a think step's own, nor an item or a text made from one. A function that
 * answers what it was given is not seen through; the person sees each send's real recipient.
 */
const recipientProblems = (
  steps: readonly Step[],
  facts: Facts
): readonly string[] => {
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
      const paths = new Set(steering(step, facts).map(({ path }) => path));
      for (const path of paths) {
        if (fromModel.has(rootOf(path))) {
          problems.push(
            `Step ${step.id} lets a model's answer, {{${path}}}, say where it goes or what it starts. A stranger's text could steer that: write the address in, or take it from the event or from what a function answered. A model's answer is used by its fields, such as {{${rootOf(path)}.text}}, and only as content.`
          );
        }
      }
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

/** Asked before anything else: the rest looks at every step. */
export const lengthProblems = ({
  steps,
}: Pick<Definition, "steps">): readonly string[] => {
  const count = everyStep(steps).length;
  return count > MOST_STEPS
    ? [
        `It has ${count} steps, those inside others included, and may have ${MOST_STEPS}. Take fewer, or make several automations.`,
      ]
    : [];
};

/** Everything wrong with it, or an empty list. */
export const problemsOf = (
  definition: Definition,
  facts: Facts
): readonly string[] => [
  ...lengthProblems(definition),
  ...(isNamed(definition.name)
    ? []
    : ["Its name has no letter or digit a person can see: give it one."]),
  ...eventProblems(definition.trigger, facts),
  ...nameProblems(definition.steps),
  ...pathProblems(
    definition.steps,
    new Map([["event", eventPlace(definition.trigger, facts)]]),
    facts
  ),
  ...recipientProblems(definition.steps, facts),
  ...everyStep(definition.steps).flatMap((step) => [
    ...wordingProblems(step),
    ...listProblems(step),
    ...unreadProblems(step),
    ...linkProblems(step),
    ...taskProblems(step),
    ...conditionsOf(step).flatMap((each) => conditionProblems(step, each)),
    ...(step.kind === "call" ? callProblems(step, facts) : []),
    ...(step.kind === "call" && step.function === NOTIFY
      ? tellProblems(step)
      : []),
  ]),
];

/**
 * Whether what starts it may leave out when it happened, so an older change can pass for a new one.
 * An event that only sometimes says it counts: the ones without it are often those that waited.
 */
export const mayBeOlder = (
  { trigger }: Pick<Definition, "trigger">,
  facts: Facts
): boolean =>
  trigger.kind === "event" &&
  facts.get(trigger.event)?.needs.includes("at") !== true;

/** Whether its steps read something of the event that starts it, so it cannot be started without one. */
export const needsEvent = ({
  steps,
  trigger,
}: Pick<Definition, "steps" | "trigger">): boolean =>
  trigger.kind !== "schedule" &&
  everyStep(steps)
    .flatMap(filledIn)
    .flatMap(pathsIn)
    .some(({ optional, path }) => !optional && rootOf(path) === "event");
