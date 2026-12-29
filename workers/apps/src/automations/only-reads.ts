// The narrow kind of automation: it reads, and tells the person. A yes to saving one covers what it
// is, not what each run then does with what it read, and an address that is opened or a message to
// somebody else can carry that away with nobody asked. Until the engine's rules judge those call by
// call, this worker lets nothing else through; the setting `onlyReads` says when that is so.
import { Effect, Predicate } from "effect";
import type { Schema } from "effect";

import { settings } from "../settings.ts";
import type { Facts, FunctionFacts } from "./check.ts";
import { everyStep } from "./definition.ts";
import type { Step } from "./definition.ts";
import { readFacts } from "./facts.ts";
import { isOfChats, leadsToAgents } from "./iiis-own.ts";
import { isLink } from "./links.ts";
import { NOT_READ, NOTIFY } from "./next.ts";
import type { NextCall } from "./next.ts";
import { isList, isObject } from "./values.ts";
import { saysOpened } from "./where.ts";

const opens = (value: Schema.Json, isAddress = false): boolean => {
  if (isList(value)) {
    return value.some((item) => opens(item, isAddress));
  }
  if (isObject(value)) {
    return Object.entries(value).some(([name, item]) =>
      opens(item, isAddress || saysOpened(name))
    );
  }
  return (
    (isAddress && value !== null && value !== "" && value !== false) ||
    (Predicate.isString(value) && isLink(value))
  );
};

/** What to do instead, for the agent that wrote it and the person who reads why a run ended. */
const INSTEAD =
  "For now an automation here may only read, and tell the person with notify::send.";

/**
 * Whether it is iii's word for telling the person something: a run sends that under the automation's
 * name and counts it. Another function that reaches the person would do neither.
 */
const tellsPerson = (id: string, known: FunctionFacts): boolean =>
  id === NOTIFY && known.tellsPerson === true;

const notHere = (id: string) => `${id} is not on this engine now.`;

/** One call, with its arguments as they are written or as a run filled them. */
interface Made {
  readonly function: string;
  readonly given: Schema.Json;
  readonly title: string;
}

const callsOf = (steps: readonly Step[]): readonly Made[] =>
  everyStep(steps).flatMap((step) =>
    step.kind === "call"
      ? [{ function: step.function, given: step.with ?? {}, title: step.title }]
      : []
  );

/** Those of a run's functions that are not here, for a run that is given up. */
export const awayNow = (steps: readonly Step[]) =>
  Effect.gen(function* findAway() {
    const ids = [...new Set(callsOf(steps).map((made) => made.function))];
    const facts = yield* readFacts(ids);
    return ids.flatMap((id) => (facts.has(id) ? [] : [notHere(id)]));
  });

/**
 * Why a call may not be made, by what the engine says of its function: allowed is what says it only
 * reads or tells only the person, so a function that says nothing of itself is not. One the engine
 * does not know is not judged here.
 */
const refusal = (
  { function: called, given, title }: Made,
  known: FunctionFacts | undefined
): string | undefined => {
  if (known === undefined || tellsPerson(called, known)) {
    return undefined;
  }
  if (known.onlyReads !== true) {
    return `${title}: ${called} does more than read, or does not say that it only reads. ${INSTEAD}`;
  }
  return opens(given)
    ? `${title}: ${called} would open an address it is given. ${INSTEAD}`
    : undefined;
};

/**
 * No step starts or goes on with a chat with an agent, whatever `onlyReads` says: a chat step does, with
 * an agent that may call nothing. One the engine does not know is named only where its id says it all.
 */
const toAgent = (
  { function: called, title }: Made,
  known: FunctionFacts | undefined
): string | undefined => {
  if (!leadsToAgents(called, known ?? { onlyReads: true })) {
    return undefined;
  }
  const why = isOfChats(called)
    ? "starts chats with agents or goes on with them"
    : "is of a worker that can reach agents or run programs, and does not say that it only reads";
  return `${title}: ${called} ${why}, so no automation may call it. To have an agent look at something, write a chat step.`;
};

/** Every step that may not be there; where this engine lets automations do more, only what leads to an agent. */
export const notAllowed = (steps: readonly Step[], facts: Facts) =>
  Effect.gen(function* findOthers() {
    const { onlyReads } = yield* settings.get;
    const problems = callsOf(steps).flatMap((made) => {
      const known = facts.get(made.function);
      return (
        toAgent(made, known) ??
        (onlyReads ? refusal(made, known) : undefined) ??
        []
      );
    });
    return [...new Set(problems)];
  });

/** The same by what the engine says at this moment: a function may be another one since the save. */
export const refusedNow = (steps: readonly Step[]) =>
  Effect.gen(function* lookAgain() {
    const named = new Set(callsOf(steps).map((made) => made.function));
    return yield* notAllowed(steps, yield* readFacts([...named]));
  });

export type Verdict =
  | { readonly kind: "fine"; readonly payload: Schema.Json }
  | { readonly kind: "refused"; readonly why: string }
  /** Its worker is away, or the settings are not read yet: to be asked again, and no end of the run. */
  | { readonly kind: "unknown"; readonly why: string };

/**
 * A step's own call: a question to the person or to a model is nobody's function, and a chat it starts
 * looks itself at what the agent in it may call.
 */
const judgeOwn = (step: Step, fine: Verdict) =>
  Effect.gen(function* judgeOwnStep() {
    // Whether automations may start chats is not known yet: asked again, or its item would lose its chat.
    return step.kind === "chat" && !(yield* settings.loaded)
      ? ({ kind: "unknown", why: NOT_READ } satisfies Verdict)
      : fine;
  });

/**
 * The call a run is about to make, with what it really sends. Only this one: a step it may never come
 * to, or a worker that is back later than this one, ends no run.
 */
export const judgeCall = (steps: readonly Step[], next: NextCall) =>
  Effect.gen(function* judgeNext() {
    const fine: Verdict = { kind: "fine", payload: next.payload };
    const step = everyStep(steps).find(({ id }) => id === next.step);
    if (
      step?.kind === "ask" ||
      step?.kind === "chat" ||
      step?.kind === "think"
    ) {
      return yield* judgeOwn(step, fine);
    }
    const { onlyReads } = yield* settings.get;
    // Without a word of its own: whether that would make a difference is asked only then.
    const mayLead = leadsToAgents(next.function);
    if (!onlyReads && !mayLead) {
      return fine;
    }
    const known = (yield* readFacts([next.function])).get(next.function);
    const made = {
      function: next.function,
      given: next.payload,
      title: next.title,
    };
    const leads = toAgent(made, known);
    if (leads !== undefined) {
      return { kind: "refused", why: leads } satisfies Verdict;
    }
    if (known === undefined) {
      const mayFail = step?.kind === "call" && step.ifItFails === "goOn";
      // One that may fail does so by itself, unless its worker is back just then.
      return mayFail && !mayLead && !opens(next.payload)
        ? ({ kind: "fine", payload: next.shown } satisfies Verdict)
        : ({ kind: "unknown", why: notHere(next.function) } satisfies Verdict);
    }
    if (!onlyReads) {
      return fine;
    }
    if (tellsPerson(next.function, known)) {
      return { kind: "fine", payload: next.shown } satisfies Verdict;
    }
    const why = refusal(made, known);
    if (why === undefined) {
      return fine;
    }
    // Until they are read the settings are the strict ones, which may not be what the person chose.
    return (yield* settings.loaded)
      ? ({ kind: "refused", why } satisfies Verdict)
      : ({
          kind: "unknown",
          why: NOT_READ,
        } satisfies Verdict);
  });
