// The narrow kind of automation: it reads, and tells the person. A yes to saving one covers what it
// is, not what each run then does with what it read, and an address that is opened or a message to
// somebody else can carry that away with nobody asked. Until the engine's rules judge those call by
// call, this worker lets nothing else through; the setting `onlyReads` says when that is so.
import { Effect, Predicate } from "effect";
import type { Schema } from "effect";

import { settings } from "../settings.ts";
import type { Facts } from "./check.ts";
import { everyStep } from "./definition.ts";
import type { Step } from "./definition.ts";
import { readFacts } from "./facts.ts";
import { isList, isObject } from "./values.ts";
import { saysOpened } from "./where.ts";

/** Written as a link, whatever the argument is called. */
const LINK = /^\s*(?:[a-z][a-z0-9+.-]*:\/\/|https?:|\/\/)/iu;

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
    (isAddress && value !== null && value !== "") ||
    (Predicate.isString(value) && LINK.test(value))
  );
};

/** What to do instead, for the agent that wrote it and the person who reads why a run ended. */
const INSTEAD =
  "For now an automation here may only read, and tell the person with notify::send.";

const calls = (steps: readonly Step[]) =>
  everyStep(steps).flatMap((step) => (step.kind === "call" ? [step] : []));

/**
 * Why a step may not be in one, by what the engine says of its function: allowed is what says it
 * only reads or tells only the person, so a function that says nothing of itself is not.
 */
const refusal = (
  {
    function: called,
    title,
    with: given = {},
  }: ReturnType<typeof calls>[number],
  facts: Facts
): readonly string[] => {
  const known = facts.get(called);
  if (known === undefined) {
    // Save says so already; in a run it is a worker that is away, and the call would fail as well.
    return [`${title}: ${called} is not on this engine now.`];
  }
  if (known.tellsPerson === true) {
    return [];
  }
  if (known.onlyReads !== true) {
    return [
      `${title}: ${called} does more than read, or does not say that it only reads. ${INSTEAD}`,
    ];
  }
  return opens(given)
    ? [`${title}: ${called} would open an address it is given. ${INSTEAD}`]
    : [];
};

/** Every step that may not be there, or none where this engine lets automations do more. */
export const notOnlyReads = (steps: readonly Step[], facts: Facts) =>
  Effect.gen(function* findOthers() {
    const { onlyReads } = yield* settings.get;
    return onlyReads
      ? [...new Set(calls(steps).flatMap((step) => refusal(step, facts)))]
      : [];
  });

/** The same by what the engine says at this moment: a function may be another one since the save. */
export const refusedNow = (steps: readonly Step[]) =>
  Effect.gen(function* lookAgain() {
    const { onlyReads } = yield* settings.get;
    if (!onlyReads) {
      return [];
    }
    const named = new Set(calls(steps).map((step) => step.function));
    return yield* notOnlyReads(steps, yield* readFacts([...named]));
  });
