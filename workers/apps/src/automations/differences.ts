// What a change of an automation makes different of the one that is there. A save stores what it is
// given and nothing else, so what an agent left out is gone: it may run for more, more often or with
// less asked than before, and nobody would see it in the new one alone.
import * as Equal from "effect/Equal";

import type { Definition, Step } from "./definition.ts";
import { cutEnd } from "./describe-save.ts";
import { headerOf } from "./next.ts";

const NAME_SHOWN = 24;

/** A name from the automation, in quotes: a filter may be called `gone`, an argument `place`. */
const nameAs = (name: string): string => `"${cutEnd(name, NAME_SHOWN)}"`;

/** A step's id is one word of up to 40 letters and digits, so it is never cut; it may be `gone` too. */
const stepAs = (id: string): string => `"${id}"`;

interface Placed {
  readonly step: Step;
  /** The steps it is inside of, and in which way of an `if`. */
  readonly place: string;
}

const placed = (steps: readonly Step[], place = ""): readonly Placed[] =>
  steps.flatMap((step) => {
    const inside = (more: readonly Step[], way: string) =>
      placed(more, `${place}/${step.id}.${way}`);
    if (step.kind === "if") {
      return [
        { place, step },
        ...inside(step.yes, "yes"),
        ...inside(step.no ?? [], "no"),
      ];
    }
    return step.kind === "each"
      ? [{ place, step }, ...inside(step.steps, "each")]
      : [{ place, step }];
  });

type Fields = ReadonlyMap<string, unknown>;

type NamesOf<Of> = Of extends unknown ? keyof Of : never;
/** Told apart from what a step does: where it stands, what is inside it, and its arguments by name. */
type ToldElsewhere = "id" | "kind" | "no" | "steps" | "title" | "with" | "yes";

/** What a step does is in these, by the words they are told with: a new field has to be in one of the two. */
const WORDS: Readonly<
  Record<Exclude<NamesOf<Step>, ToldElsewhere> | "heading", string>
> = {
  about: "text it is about",
  answer: "answer",
  as: "item name",
  function: "function",
  heading: "title",
  ifItFails: "way to fail",
  list: "list",
  onlyIf: "condition",
  mayCall: "functions of the chat",
  options: "options",
  prompt: "prompt",
  question: "question",
  task: "task",
  text: "text",
  when: "condition",
};
const CALLED = new Map(Object.entries(WORDS));

/** The title where the person may decide by it: as the head of a question, or beside a call that asks. */
const headingOf = (step: Step) =>
  step.kind === "ask" || step.kind === "call"
    ? { heading: headerOf(step) }
    : {};

const fieldsOf = (step: Step): Fields =>
  new Map(
    Object.entries({ ...step, ...headingOf(step) }).flatMap(
      ([name, value]): [string, unknown][] => {
        const called = CALLED.get(name);
        // To stop is what it does when nothing is said.
        const isUnsaid = name === "ifItFails" && value === "stop";
        return called === undefined || isUnsaid ? [] : [[called, value]];
      }
    )
  );

const argumentsOf = (step: Step): Fields =>
  new Map(step.kind === "call" ? Object.entries(step.with ?? {}) : []);

interface Difference {
  readonly text: string;
  /** What is gone comes first, what is new last. */
  readonly weight: 0 | 1 | 2;
}

/** The fields that differ, each called what `called` makes of its name. */
const between = (
  was: Fields,
  now: Fields,
  called: (name: string) => string
): readonly Difference[] =>
  [...new Set([...was.keys(), ...now.keys()])].flatMap(
    (name): readonly Difference[] => {
      const [before, after] = [was.get(name), now.get(name)];
      if (Equal.equals(before, after)) {
        return [];
      }
      if (after === undefined) {
        return [{ text: `${called(name)} gone`, weight: 0 }];
      }
      return before === undefined
        ? [{ text: `${called(name)} new`, weight: 2 }]
        : [{ text: called(name), weight: 1 }];
    }
  );

const betweenSteps = (was: Placed, now: Placed): readonly Difference[] => {
  const { id } = was.step;
  if (was.step.kind !== now.step.kind) {
    return [{ text: `step ${stepAs(id)} is now ${now.step.kind}`, weight: 0 }];
  }
  return [
    ...(was.place === now.place
      ? []
      : [{ text: `place of ${stepAs(id)}`, weight: 0 } as const]),
    ...between(
      fieldsOf(was.step),
      fieldsOf(now.step),
      (name) => `${name} of ${stepAs(id)}`
    ),
    ...between(
      argumentsOf(was.step),
      argumentsOf(now.step),
      (name) => `${nameAs(name)} of ${stepAs(id)}`
    ),
  ];
};

type Compared = Pick<Definition, "mostRunsPerHour" | "steps" | "trigger">;

/** What starts it, its filters aside: those are told one by one. */
const startOf = ({ trigger }: Compared): readonly string[] => {
  if (trigger.kind === "event") {
    return [trigger.kind, trigger.event];
  }
  return trigger.kind === "schedule"
    ? [trigger.kind, trigger.at, trigger.timezone]
    : [trigger.kind];
};

const filtersOf = ({ trigger }: Compared): Fields =>
  new Map(trigger.kind === "event" ? Object.entries(trigger.where ?? {}) : []);

const byId = (steps: readonly Step[]) =>
  new Map(placed(steps).map((one) => [one.step.id, one]));

const betweenLimits = (
  was: number | undefined,
  now: number | undefined
): readonly Difference[] => {
  if (was === now) {
    return [];
  }
  if (now === undefined) {
    return [{ text: `limit ${was} gone`, weight: 0 }];
  }
  return was === undefined
    ? [{ text: `limit ${now} new`, weight: 2 }]
    : [{ text: `limit ${was} to ${now}`, weight: 0 }];
};

const orderOf = (
  steps: ReadonlyMap<string, Placed>,
  among: ReadonlyMap<string, Placed>
) => [...steps.keys()].filter((id) => among.has(id)).join(" ");

/** What is different, what matters most to whoever is asked first; its name aside. */
export const differences = (
  was: Compared,
  now: Compared
): readonly string[] => {
  const [before, after] = [byId(was.steps), byId(now.steps)];
  const found: readonly Difference[] = [
    ...betweenLimits(was.mostRunsPerHour, now.mostRunsPerHour),
    ...(Equal.equals(startOf(was), startOf(now))
      ? []
      : [{ text: "what starts it", weight: 1 } as const]),
    ...between(
      filtersOf(was),
      filtersOf(now),
      (name) => `filter ${nameAs(name)}`
    ),
    ...[...before].flatMap(([id, one]): readonly Difference[] => {
      const same = after.get(id);
      return same === undefined
        ? [{ text: `step ${stepAs(id)} gone`, weight: 0 }]
        : betweenSteps(one, same);
    }),
    ...[...after.keys()].flatMap((id) =>
      before.has(id)
        ? []
        : [{ text: `step ${stepAs(id)} new`, weight: 2 } as const]
    ),
    ...(orderOf(before, after) === orderOf(after, before)
      ? []
      : [{ text: "order of steps", weight: 1 } as const]),
  ];
  return found.toSorted((a, b) => a.weight - b.weight).map(({ text }) => text);
};
