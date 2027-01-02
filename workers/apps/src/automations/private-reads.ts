// What an automation that reads a person's mail, tickets or calendar may be made of. A stranger wrote some of what
// it reads, and no person is there when it runs: so it reads and then tells the person, and nothing a
// stranger wrote says what is read next. All of it is told from the definition, before it is saved, and
// looked at again before each call. Pure.
import * as Predicate from "effect/Predicate";
import type * as Schema from "effect/Schema";

import { conditionTexts } from "./check.ts";
import { everyStep } from "./definition.ts";
import type { Definition, IfStep, Step } from "./definition.ts";
import { NOTIFY } from "./next.ts";
import { isObject, isOnePath, pathsIn } from "./values.ts";

/** An account or a calendar as it stands on the card: an address, or a word such as primary. */
const NAMED = /^[\w#%+.@-]{1,100}$/u;

/** What an id or a key looks like as its service gives it: nothing that could be a search or an address. */
const FORMS = {
  /** Whether it is one of the connected accounts is asked when the call is made. */
  account: NAMED,
  gmailId: /^[0-9a-f]{10,32}$/u,
  jiraId: /^[0-9]{1,20}$/u,
  jiraKey: /^[A-Z][A-Z0-9_]{1,19}-[0-9]{1,9}$/u,
  jiraSite: /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u,
  moment:
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/u,
};
type Form = keyof typeof FORMS;

interface Read {
  /** What the person calls it on the card, and what holds the names it is written with. */
  readonly of: "gmail" | "google-calendar" | "jira";
  /** The arguments the definition writes out. */
  readonly fixed: readonly string[];
  /** The ones that may come from an earlier answer or the event, and the forms they may have. */
  readonly from?: Readonly<Record<string, readonly Form[]>>;
  /** What has to be written out. */
  readonly needs?: readonly string[];
}

/** The reads themselves. agent-guard has the same names: one it does not have stays refused there. */
const MAIL = { account: ["account"], id: ["gmailId"] } as const;
const ISSUE = {
  account: ["account"],
  key: ["jiraId", "jiraKey"],
  site: ["jiraSite"],
} as const;
const READS = new Map<string, Read>(
  Object.entries({
    "gmail::messages::get": { fixed: [], from: MAIL, of: "gmail" },
    "gmail::messages::list": {
      fixed: ["account", "label_id", "limit", "query"],
      of: "gmail",
    },
    "gmail::messages::read": { fixed: [], from: MAIL, of: "gmail" },
    "gmail::messages::search": {
      fixed: ["account", "limit", "query"],
      of: "gmail",
    },
    "gmail::threads::read": { fixed: [], from: MAIL, of: "gmail" },
    "google-calendar::events::list": {
      fixed: [
        "account",
        "calendar_id",
        "event_type",
        "limit",
        "single_events",
        "time_zone",
      ],
      from: { from: ["moment"], to: ["moment"] },
      // Left out, a calendar somebody else shared could come along unseen.
      needs: ["calendar_id"],
      of: "google-calendar",
    },
    "jira::comments::list": { fixed: ["limit"], from: ISSUE, of: "jira" },
    "jira::issues::get": { fixed: ["fields"], from: ISSUE, of: "jira" },
    "jira::issues::search": {
      fixed: ["account", "fields", "jql", "limit", "site"],
      of: "jira",
    },
  } satisfies Record<string, Read>)
);

/** What a schedule gives a run, beside the events of workers. */
const SCHEDULE = "(schedule)";

/**
 * Where such a value may stand: a field the service fills itself. By function or event, each place with
 * `[]` for an item of a list.
 */
const GIVEN = new Map<string, Readonly<Record<string, Form>>>(
  Object.entries({
    "gmail::messages::get": { id: "gmailId", thread_id: "gmailId" },
    "gmail::messages::list": {
      "messages.[].id": "gmailId",
      "messages.[].thread_id": "gmailId",
    },
    "gmail::messages::read": { id: "gmailId", thread_id: "gmailId" },
    "gmail::messages::search": {
      "messages.[].account": "account",
      "messages.[].id": "gmailId",
      "messages.[].thread_id": "gmailId",
    },
    "gmail::on-message-changed": {
      account: "account",
      message_id: "gmailId",
      thread_id: "gmailId",
    },
    "gmail::on-message-received": {
      account: "account",
      message_id: "gmailId",
      thread_id: "gmailId",
    },
    "jira::issues::get": { key: "jiraKey" },
    "jira::issues::search": { "issues.[].key": "jiraKey" },
    "jira::on-issue-changed": {
      account: "account",
      issue_id: "jiraId",
      site: "jiraSite",
    },
    // This worker works them out from the clock.
    [SCHEDULE]: { dayEnds: "moment", dayStarts: "moment" },
  } satisfies Record<string, Readonly<Record<string, Form>>>)
);

export const isPrivateRead = (id: string): boolean => READS.has(id);

/** Whether the rules here hold for an automation at all. */
export const readsPrivately = (steps: readonly Step[]): boolean =>
  everyStep(steps).some(
    (step) => step.kind === "call" && isPrivateRead(step.function)
  );

/** What a name in the steps stands for: a function's answer or an event, and a place in it. */
interface Origin {
  readonly of: string;
  readonly place: readonly string[];
}

const originOf = (
  path: string,
  origins: ReadonlyMap<string, Origin>
): Origin | undefined => {
  const [name = "", ...rest] = path.split(".");
  const from = origins.get(name);
  return from === undefined
    ? undefined
    : {
        of: from.of,
        place: [
          ...from.place,
          ...rest.map((key) => (/^\d+$/u.test(key) ? "[]" : key)),
        ],
      };
};

/** Every name of the steps with its origin; a definition gives no name twice. */
const originsOf = ({
  steps,
  trigger,
}: Pick<Definition, "steps" | "trigger">): ReadonlyMap<string, Origin> => {
  const origins = new Map<string, Origin>();
  if (trigger.kind === "event") {
    origins.set("event", { of: trigger.event, place: [] });
  } else if (trigger.kind === "schedule") {
    origins.set("event", { of: SCHEDULE, place: [] });
  }
  for (const step of everyStep(steps)) {
    if (step.kind === "call") {
      origins.set(step.id, { of: step.function, place: [] });
    } else if (step.kind === "each") {
      const [list, ...more] = isOnePath(step.list) ? pathsIn(step.list) : [];
      const found =
        list === undefined || more.length > 0
          ? undefined
          : originOf(list.path, origins);
      if (found !== undefined) {
        origins.set(step.as, { ...found, place: [...found.place, "[]"] });
      }
    }
  }
  return origins;
};

/** The form of what stands at a path, where the service fills that place itself. */
const formAt = (
  path: string,
  origins: ReadonlyMap<string, Origin>
): Form | undefined => {
  const origin = originOf(path, origins);
  const places = origin === undefined ? undefined : GIVEN.get(origin.of);
  const place = origin?.place.join(".") ?? "";
  return places !== undefined && Object.hasOwn(places, place)
    ? places[place]
    : undefined;
};

const isWritten = (value: Schema.Json): boolean =>
  !JSON.stringify(value).includes("{{");

const argumentProblem = (
  name: string,
  value: Schema.Json,
  { fixed, from = {} }: Read,
  origins: ReadonlyMap<string, Origin>
): string | undefined => {
  const forms = Object.hasOwn(from, name) ? from[name] : undefined;
  if (forms === undefined && !fixed.includes(name)) {
    return `${name} cannot be used in an automation`;
  }
  if (isWritten(value)) {
    return undefined;
  }
  if (forms === undefined) {
    return `${name} has to be written out, with no {{path}} in it`;
  }
  const [path, ...more] =
    Predicate.isString(value) && isOnePath(value) ? pathsIn(value) : [];
  const form =
    path === undefined || more.length > 0
      ? undefined
      : formAt(path.path, origins);
  return form !== undefined && forms.includes(form)
    ? undefined
    : `${name} may only be what a search or the event itself gives for it, as one {{path}}`;
};

const ONLY_TELLS =
  "An automation that reads mail, tickets or a calendar may only read those and then tell the person";

type Said = "ask" | "think";

/** Whose answer stands in a value, if any: a model's before the person's. */
const saidIn = (
  value: Schema.Json,
  said: ReadonlyMap<string, Said>
): Said | undefined => {
  const found = pathsIn(value).map(({ path }) =>
    said.get(path.split(".")[0] ?? "")
  );
  return found.includes("think")
    ? "think"
    : found.find((one) => one !== undefined);
};

/** What a model or the person answered, by the names that hold it: a collected text may, too. */
const answersIn = (steps: readonly Step[]): ReadonlyMap<string, Said> => {
  const said = new Map<string, Said>();
  for (const step of everyStep(steps)) {
    if (step.kind === "think" || step.kind === "ask") {
      said.set(step.id, step.kind);
    } else if (step.kind === "collect") {
      const from = saidIn([step.list, step.text], said);
      if (from !== undefined) {
        said.set(step.id, from);
      }
    }
  }
  return said;
};
const onlyStops = ({ no = [], yes }: IfStep): boolean =>
  [...yes, ...no].every(({ kind }) => kind === "stop");

const SECRET =
  /\b(?:pass ?(?:word|code|phrase)|code|pin|token|secret|(?:api|access|private|secret) key|passwort|kennwort)s?\b/iu;

/** What a step may not do with an answer: it goes into the message to the person, and nowhere else. */
const answerProblem = (
  step: Step,
  said: ReadonlyMap<string, Said>
): string | undefined => {
  const isAnswer = (...values: readonly (Schema.Json | undefined)[]) =>
    saidIn(
      values.map((value) => value ?? null),
      said
    );
  const only = "an answer of a model or the person goes into the message only";
  switch (step.kind) {
    case "if": {
      const whose = isAnswer(...conditionTexts(step.when));
      return whose === undefined || (whose === "ask" && onlyStops(step))
        ? undefined
        : `${only}, and decides no step but a stop after the person's own`;
    }
    case "each": {
      return isAnswer(step.list) && only;
    }
    case "collect": {
      return isAnswer(step.list, ...conditionTexts(step.onlyIf ?? {})) && only;
    }
    case "chat": {
      return isAnswer(step.about, step.task) && only;
    }
    case "think": {
      return isAnswer(step.prompt) && only;
    }
    case "ask": {
      const words = [step.title, step.question, ...step.options];
      if (pathsIn(words).length > 0) {
        return "its question and options have to be written out, with no {{path}} in them";
      }
      return words.some((text) => SECRET.test(text))
        ? "it must not ask for a password, a code or a key"
        : undefined;
    }
    case "call":
    case "stop": {
      return undefined;
    }
    default: {
      return step satisfies never;
    }
  }
};

const some = (problem: string | undefined): readonly string[] =>
  problem === undefined ? [] : [problem];

const rowOf = (value: Schema.Json | undefined): string | undefined => {
  const [named] =
    Predicate.isString(value) && isOnePath(value) ? pathsIn(value) : [];
  return named?.path.split(".").slice(0, -1).join(".");
};

/** The account and the site are those of the very mail or ticket, from the same row or the event. */
const rowProblem = (
  given: Readonly<Record<string, Schema.Json>>
): string | undefined => {
  const row = rowOf(given.id ?? given.key);
  return ["account", "site"].every((name) => {
    const own = rowOf(given[name]);
    return own === undefined || own === row;
  })
    ? undefined
    : "its account and site have to come from where its id or key does";
};

const stepProblems = (
  step: Step,
  origins: ReadonlyMap<string, Origin>
): readonly string[] => {
  if (step.kind !== "call" || step.function === NOTIFY) {
    return [];
  }
  const read = isPrivateRead(step.function)
    ? READS.get(step.function)
    : undefined;
  if (read === undefined) {
    return [
      `${ONLY_TELLS}: step ${step.id} calls ${step.function}. Make that an automation of its own.`,
    ];
  }
  const given = step.with ?? {};
  return [
    ...Object.entries(given).flatMap(([name, value]) =>
      some(argumentProblem(name, value, read, origins))
    ),
    ...(read.needs ?? []).flatMap((name) =>
      given[name] === undefined ? [`${name} has to be written out`] : []
    ),
    ...(given.account === undefined
      ? ["account has to be written out, or come from where its id or key does"]
      : []),
    ...some(rowProblem(given)),
    ...["account", "calendar_id"].flatMap((name) => {
      const value = given[name];
      const isName =
        value === undefined ||
        !isWritten(value) ||
        (Predicate.isString(value) && NAMED.test(value));
      return isName ? [] : [`${name} is no name that fits on the card`];
    }),
  ].map((problem) => `Step ${step.id} reads what strangers write: ${problem}.`);
};

/** What an automation may read, as its card says it. */
interface Reach {
  readonly calendars: ReadonlySet<string>;
  readonly names: ReadonlySet<string>;
  readonly of: Read["of"];
}

const SERVICES = ["gmail", "jira", "google-calendar"] as const;

const isOfService = (event: string) =>
  SERVICES.some((of) => event.startsWith(`${of}::`));

/** The accounts it names, by service. One taken from a row or the event is in there already. */
export const accountsRead = ({
  steps,
  trigger,
}: Pick<Definition, "steps" | "trigger">): readonly Reach[] => {
  const reads = everyStep(steps).flatMap((step) => {
    const read = step.kind === "call" ? READS.get(step.function) : undefined;
    return step.kind === "call" && read !== undefined
      ? [{ given: step.with ?? {}, of: read.of }]
      : [];
  });
  return SERVICES.flatMap((of) => {
    const own = reads.filter((read) => read.of === of);
    if (own.length === 0) {
      return [];
    }
    const from =
      trigger.kind === "event" && trigger.event.startsWith(`${of}::`)
        ? [{ given: trigger.where ?? {}, of }]
        : [];
    return [
      {
        calendars: new Set(
          own.flatMap(({ given }) =>
            Predicate.isString(given.calendar_id) ? [given.calendar_id] : []
          )
        ),
        names: new Set(
          [...own, ...from].flatMap(({ given: { account } }) =>
            Predicate.isString(account) && isWritten(account) ? [account] : []
          )
        ),
        of,
      },
    ];
  });
};

const CALLED = {
  gmail: "the mail of",
  "google-calendar": "of",
  jira: "the tickets of",
};

const reachWords = ({ calendars, names, of }: Reach): string => {
  const accounts = `${CALLED[of]} ${[...names].join(", ")}`;
  return calendars.size === 0
    ? accounts
    : `the calendars ${[...calendars].join(", ")} ${accounts}`;
};

/** What the card says an automation reads; nothing for one that reads none of it. */
export const readsInWords = (
  definition: Pick<Definition, "steps" | "trigger">
): string => accountsRead(definition).map(reachWords).join(" and ");

/** Without it every connected mailbox would start it, also one the person connects later. */
const eventProblems = (trigger: Definition["trigger"]): readonly string[] =>
  trigger.kind === "event" &&
  isOfService(trigger.event) &&
  !(
    Predicate.isString(trigger.where?.account) &&
    NAMED.test(trigger.where.account)
  )
    ? [
        "What starts it is of one account: name that in where, as { account: work }. For two accounts make two automations.",
      ]
    : [];

/** Why an automation that reads privately may not be as it is; nothing for every other one. */
export const privateProblems = (
  definition: Pick<Definition, "steps" | "trigger">
): readonly string[] => {
  if (!readsPrivately(definition.steps)) {
    return [];
  }
  const origins = originsOf(definition);
  const said = answersIn(definition.steps);
  const problems = everyStep(definition.steps).flatMap((step) => {
    const problem = answerProblem(step, said);
    return [
      ...stepProblems(step, origins),
      ...(problem === undefined
        ? []
        : [`Step ${step.id}, in an automation that reads mail: ${problem}.`]),
    ];
  });
  return [...eventProblems(definition.trigger), ...problems];
};

/** Whether what a run is about to send to such a read has the forms it may have, whatever was answered. */
export const hasItsForms = (id: string, given: Schema.Json): boolean =>
  !isPrivateRead(id) ||
  (isObject(given) &&
    Object.entries(READS.get(id)?.from ?? {}).every(([name, forms]) => {
      const value = given[name];
      return (
        value === undefined ||
        (Predicate.isString(value) &&
          forms.some((form) => FORMS[form].test(value)))
      );
    }));
