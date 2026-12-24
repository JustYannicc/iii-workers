// The one line a person reads before an agent's automation is saved: what starts it, where it can
// reach, and what it calls. approval-gate shows 256 characters and cuts the rest without a word, so
// the line keeps to that itself and says how much it left out.
import * as Predicate from "effect/Predicate";
import type * as Schema from "effect/Schema";

import { everyStep } from "./definition.ts";
import type { Definition, Step } from "./definition.ts";
import { functionOf } from "./next.ts";
import { isList, isObject } from "./values.ts";

/** What approval-gate shows of a description. */
export const SHOWN = 256;
const NAME_SHOWN = 40;
const PART_SHOWN = 70;

/** Arguments that say where something goes, by the last word of their name. */
const WHERE =
  /(?:^|_|-)(?:address(?:es)?|bcc|cc|channel|chat|domain|email|endpoint|host|href|link|number|phone|recipients?|to|uri|urls?|webhook)$/u;
const snake = (name: string) =>
  name.replaceAll(/(?<=[a-z0-9])(?=[A-Z])/gu, "_").toLowerCase();

/** Addresses inside any other text: a link, a mail address, a host with a path, a phone number. */
const ADDRESS =
  /[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+|[^\s"'<>@{}]+@[^\s"'<>@{}]+|(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s"'<>]*|\+\d[\d ()-]{6,}\d/giu;

const addressesIn = (
  value: Schema.Json,
  isWhere: boolean
): readonly string[] => {
  if (Predicate.isString(value)) {
    return isWhere && value.trim() !== ""
      ? [value.trim()]
      : [...value.matchAll(ADDRESS)].map(([found]) => found);
  }
  if (isList(value)) {
    return value.flatMap((item) => addressesIn(item, isWhere));
  }
  return isObject(value)
    ? Object.entries(value).flatMap(([name, item]) =>
        addressesIn(item, isWhere || WHERE.test(snake(name)))
      )
    : [];
};

const textsOf = (step: Step): Schema.Json => {
  if (step.kind === "call") {
    return step.with ?? {};
  }
  if (step.kind === "think") {
    return [step.prompt, step.answer];
  }
  return step.kind === "collect" ? step.text : null;
};

/** On one line, with nothing in it that could pass for the line's own words. */
const plain = (text: string, most: number) => {
  const line = text.replaceAll(/[\s"\p{C}]+/gu, " ").trim();
  return line.length > most ? `${line.slice(0, most - 1)}…` : line;
};

const startsOn = ({ trigger }: Pick<Definition, "trigger">): string => {
  if (trigger.kind === "event") {
    return `on ${plain(trigger.event, PART_SHOWN)}`;
  }
  return trigger.kind === "schedule"
    ? `at ${plain(`${trigger.at} ${trigger.timezone}`, PART_SHOWN)}`
    : "by hand";
};

const LEFT_OUT = " Not shown: 99 addresses, 99 functions.".length;

/** `parts` after `label` while they fit in `room`, and how many did not. */
const listed = (label: string, parts: readonly string[], room: number) => {
  let line = "";
  let shown = 0;
  for (const part of parts) {
    const next = `${line === "" ? ` ${label}: ` : `${line}, `}${plain(part, PART_SHOWN)}`;
    if (next.length + 1 > room) {
      break;
    }
    line = next;
    shown += 1;
  }
  return { left: parts.length - shown, line: line === "" ? "" : `${line}.` };
};

const counted = (count: number, one: string, more: string) =>
  count === 0 ? [] : [`${count} ${count === 1 ? one : more}`];

export const describeSaving = ({
  id,
  name,
  steps,
  trigger,
}: Pick<Definition, "name" | "steps" | "trigger"> & {
  readonly id?: string;
}): string => {
  const all = everyStep(steps);
  const addresses = [
    ...new Set(all.flatMap((step) => addressesIn(textsOf(step), false))),
  ];
  const functions = [
    ...new Set(
      all.flatMap((step) =>
        step.kind === "ask" || step.kind === "call" || step.kind === "think"
          ? [functionOf(step)]
          : []
      )
    ),
  ];
  const start = `${id === undefined ? "Save" : "Change"} automation "${plain(name, NAME_SHOWN)}", runs ${startsOn({ trigger })}.`;
  // Where it reaches comes first: that is what a person cannot guess from its name.
  const room = SHOWN - LEFT_OUT - start.length;
  const to = listed("Goes to", addresses, room);
  const calls = listed("Calls", functions, room - to.line.length);
  const left = [
    ...counted(to.left, "address", "addresses"),
    ...counted(calls.left, "function", "functions"),
  ];
  const rest = left.length === 0 ? "" : ` Not shown: ${left.join(", ")}.`;
  return `${start}${to.line}${calls.line}${rest}`;
};
