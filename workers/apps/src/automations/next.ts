// What a run does next, from its definition, what started it and the results it has so far. Pure and
// repeatable: the same results always give the same next call under the same id, so a run goes on
// after any restart from what the harness kept, and no step is made twice.
import type * as Schema from "effect/Schema";

import { everyStep } from "./definition.ts";
import type {
  AskStep,
  CallStep,
  ChatStep,
  CollectStep,
  EachStep,
  IfStep,
  Step,
  ThinkStep,
} from "./definition.ts";
import { apart } from "./links.ts";
import { asText, fill, isList, isObject, judge, mayLack } from "./values.ts";
import type { Known } from "./values.ts";

/** One finished call of a run, by the id `next` gave it. */
export interface Result {
  readonly failed: boolean;
  /** What it answered; of a failed one, `{ failed: true, message }`. */
  readonly value: Schema.Json;
  /** Why it failed, in words. */
  readonly message?: string;
}

export interface NextCall {
  readonly kind: "call";
  /** The step's id, and for a step inside `each` the item's number after it: `save.2`. */
  readonly callId: string;
  readonly step: string;
  readonly title: string;
  readonly function: string;
  readonly payload: Schema.Json;
  /** The same for a call that shows it to the person: no link a run put together from parts. */
  readonly shown: Schema.Json;
}

export type Next =
  | NextCall
  | { readonly kind: "done" }
  | {
      readonly kind: "failed";
      /** Why is in another worker's words, which can hold what the run read. */
      readonly quotes?: true;
      readonly step: string;
      readonly title: string;
      readonly why: string;
    };

/** The function a `think` step calls: this worker's own. */
export const THINK = "apps::think";
/** The function a `chat` step calls: this worker's own. */
export const START_CHAT = "apps::start-chat";
/** The function an `ask` step calls: the harness's own question card. */
export const ASK = "harness::ask";
/** Why something waits that the settings decide. */
export const NOT_READ = "This worker's settings are not read yet.";

/** iii's word for telling the person something, as a step has it. */
export const NOTIFY = "notify::send";
/** What a run calls in its place: this worker's own, which sends for a run and nobody else. */
export const TELL = "apps::tell";

/** The function a run really calls for a step that names `id`. */
export const madeAs = (id: string): string => (id === NOTIFY ? TELL : id);

/** The longest list `each` goes through. */
export const MOST_ITEMS = 100;

/** What an `ask` step's card is headed with: the harness hands the answer back as `<header>: …`. */
export const headerOf = (step: Pick<Step, "title">): string =>
  step.title.replaceAll(/\s+/gu, " ").trim();

type Walked =
  | { readonly kind: "through"; readonly known: Known }
  | { readonly kind: "ended"; readonly next: Next };

type Walk = (steps: readonly Step[], known: Known, suffix: string) => Walked;

const ended = (next: Next): Walked => ({ kind: "ended", next });

const failed = (step: Step, why: string): Walked =>
  ended({ kind: "failed", step: step.id, title: step.title, why });

const lacks = (step: Step, path: string) =>
  failed(step, `There is no ${path} to use here.`);

const withKnown = (known: Known, name: string, value: Schema.Json): Known =>
  new Map(known).set(name, value);

/** The steps that make a call. */
export type CallingStep = AskStep | CallStep | ChatStep | ThinkStep;

const makesCall = (step: Step): step is CallingStep =>
  step.kind === "ask" ||
  step.kind === "call" ||
  step.kind === "chat" ||
  step.kind === "think";

/** The function a step calls. */
export const functionOf = (step: CallingStep): string => {
  if (step.kind === "call") {
    return step.function;
  }
  return { ask: ASK, chat: START_CHAT, think: THINK }[step.kind];
};

/** Every function the steps call, each once. */
export const calledBy = (steps: readonly Step[]): readonly string[] => [
  ...new Set(
    everyStep(steps).flatMap((step) =>
      makesCall(step) ? [functionOf(step)] : []
    )
  ),
];

/** Its arguments, not filled yet. */
const argumentsOf = (step: CallingStep): Schema.Json => {
  if (step.kind === "call") {
    return step.with ?? {};
  }
  if (step.kind === "think") {
    return { answer: step.answer, prompt: step.prompt };
  }
  // Its task is the step's own, and stands beside this one, not in it. A mail without a subject is no
  // reason to end the run, and with it the chats of all that come after.
  return step.kind === "chat"
    ? { about: mayLack(step.about) }
    : { options: step.options, question: step.question };
};

/** What a call is sent. The title of a question is no text a run fills. */
const payloadOf = (step: CallingStep, filled: Schema.Json): Schema.Json => {
  if (step.kind !== "ask" || !isObject(filled)) {
    return filled;
  }
  const { options, question = "" } = filled;
  const labels = isList(options) ? options.map((label) => ({ label })) : [];
  return {
    questions: [{ header: headerOf(step), options: labels, question }],
  };
};

const request = (
  step: CallingStep,
  known: Known,
  suffix: string,
  results: ReadonlyMap<string, Result>
): Walked => {
  const callId = `${step.id}${suffix}`;
  const result = results.get(callId);
  if (result !== undefined) {
    const goesOn = step.kind === "call" && step.ifItFails === "goOn";
    return result.failed && !goesOn
      ? ended({
          kind: "failed",
          quotes: true,
          step: step.id,
          title: step.title,
          why: result.message ?? "It failed without saying why.",
        })
      : { kind: "through", known: withKnown(known, step.id, result.value) };
  }
  const filled = fill(argumentsOf(step), known);
  const shown = fill(argumentsOf(step), known, apart);
  if (!shown.ok) {
    return lacks(step, shown.missing);
  }
  return filled.ok
    ? ended({
        callId,
        function: functionOf(step),
        kind: "call",
        payload: payloadOf(
          step,
          step.kind === "ask" ? shown.value : filled.value
        ),
        shown: payloadOf(step, shown.value),
        step: step.id,
        title: step.title,
      })
    : lacks(step, filled.missing);
};

/** The items of a step's list, or why there are none to go through. */
const itemsOf = (
  step: CollectStep | EachStep,
  known: Known
): Walked | readonly Schema.Json[] => {
  const list = fill(step.list, known);
  if (!list.ok) {
    return lacks(step, list.missing);
  }
  if (!isList(list.value)) {
    return failed(step, "What it should go through is not a list.");
  }
  return list.value.length > MOST_ITEMS
    ? failed(
        step,
        `The list has ${list.value.length} items; it goes through at most ${MOST_ITEMS}.`
      )
    : list.value;
};

const collect = (step: CollectStep, known: Known): Walked => {
  const items = itemsOf(step, known);
  if ("kind" in items) {
    return items;
  }
  const lines: string[] = [];
  for (const item of items) {
    const inside = withKnown(known, step.as, item);
    const judged = judge(step.onlyIf ?? {}, inside);
    if (!judged.ok) {
      return lacks(step, judged.missing);
    }
    if (judged.holds) {
      const line = fill(step.text, inside, apart);
      if (!line.ok) {
        return lacks(step, line.missing);
      }
      lines.push(asText(line.value));
    }
  }
  const value = { count: lines.length, text: lines.join("\n") };
  return { kind: "through", known: withKnown(known, step.id, value) };
};

const each = (
  step: EachStep,
  known: Known,
  suffix: string,
  walk: Walk
): Walked => {
  const items = itemsOf(step, known);
  if ("kind" in items) {
    return items;
  }
  for (const [index, item] of items.entries()) {
    const walked = walk(
      step.steps,
      withKnown(known, step.as, item),
      `${suffix}.${index}`
    );
    if (walked.kind === "ended") {
      return walked;
    }
  }
  // What was learned inside stays inside: outside, one item's results would pass for all.
  return { kind: "through", known };
};

const choose = (
  step: IfStep,
  known: Known,
  suffix: string,
  walk: Walk
): Walked => {
  const judged = judge(step.when, known);
  return judged.ok
    ? walk(judged.holds ? step.yes : (step.no ?? []), known, suffix)
    : lacks(step, judged.missing);
};

export const nextOf = (
  steps: readonly Step[],
  event: Schema.Json,
  results: ReadonlyMap<string, Result>
): Next => {
  const walk: Walk = (list, known, suffix) => {
    let current = known;
    for (const step of list) {
      if (step.kind === "stop") {
        return ended({ kind: "done" });
      }
      let walked: Walked;
      if (step.kind === "each") {
        walked = each(step, current, suffix, walk);
      } else if (step.kind === "collect") {
        walked = collect(step, current);
      } else if (step.kind === "if") {
        walked = choose(step, current, suffix, walk);
      } else {
        walked = request(step, current, suffix, results);
      }
      if (walked.kind === "ended") {
        return walked;
      }
      current = walked.known;
    }
    return { kind: "through", known: current };
  };
  const walked = walk(steps, new Map([["event", event]]), "");
  return walked.kind === "ended" ? walked.next : { kind: "done" };
};
