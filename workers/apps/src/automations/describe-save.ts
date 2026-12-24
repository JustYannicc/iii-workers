// The one line a person reads before an agent's automation is saved: what starts it, where it can
// reach, and what it calls. approval-gate shows 256 characters and cuts the rest without a word, so
// the line keeps to that itself and says how much it left out.
import * as Predicate from "effect/Predicate";
import type * as Schema from "effect/Schema";

import { everyStep } from "./definition.ts";
import type { Definition, Step } from "./definition.ts";
import { functionOf } from "./next.ts";
import { isList, isObject } from "./values.ts";
import { saysWhere } from "./where.ts";

/** What approval-gate shows of a description. */
export const SHOWN = 256;
const NAME_SHOWN = 30;
const TRIGGER_SHOWN = 48;
const PART_SHOWN = 60;

/** On one line, with nothing in it that could pass for the line's own words. */
const plain = (text: string) => text.replaceAll(/[\s"\p{C}]+/gu, " ").trim();

/** Its start, and its end too: what an address leads to may stand there. */
const cut = (text: string, most: number) => {
  const line = plain(text);
  const end = Math.floor((most - 1) / 2);
  return line.length > most
    ? `${line.slice(0, most - 1 - end)}…${line.slice(line.length - end)}`
    : line;
};

const cutEnd = (text: string, most: number) => {
  const line = plain(text);
  return line.length > most ? `${line.slice(0, most - 1)}…` : line;
};

/** What a browser or a fetch takes for a link, `https:/host` and `https:\\\\host` among it. */
const LINK = /^(?:https?:|\/\/|[a-z][a-z0-9+.-]*:\/\/)/iu;

/** A link's scheme, the host it really leads to and what follows, read as whatever opens it does. */
const partsOf = (link: string) => {
  const whole = link.startsWith("//") ? `https:${link}` : link;
  if (URL.canParse(whole)) {
    const { hash, host, pathname, protocol, search } = new URL(whole);
    const path = `${pathname}${search}${hash}`
      .replaceAll(/%7B/giu, "{")
      .replaceAll(/%7D/giu, "}");
    return { host, path, scheme: protocol };
  }
  const at = whole.indexOf(":");
  const rest = whole.slice(at + 1).replace(/^[/\\]+/u, "");
  const end = rest.search(/[/?#\\]/u);
  const authority = end === -1 ? rest : rest.slice(0, end);
  return {
    // What stands before an @ is a name to sign in with, often made to look like another host.
    host: authority.slice(authority.lastIndexOf("@") + 1),
    path: end === -1 ? "" : rest.slice(end),
    scheme: whole.slice(0, at + 1),
  };
};

/** A link as the host it really leads to, then as much of the rest as fits. */
const linkAs = (link: string, most: number) => {
  const { host, path, scheme } = partsOf(link);
  const start = plain(`${scheme}//${host}`);
  const room = most - start.length;
  return room < 2 ? cut(start, most) : `${start}${cutEnd(path, room)}`;
};

const HOST_AND_PATH = /^(?:[a-z0-9-]+\.)+[a-z]{2,}\//iu;
const PHONE = /\+\d[\d ()-]{6,}\d/gu;

/** A host and nothing else, as a whole argument: in a longer text it may be a file's name. */
const HOST_ALONE = /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?$/iu;

const isAddress = (word: string): boolean =>
  LINK.test(word) ||
  word.includes("://") ||
  /[^@]@[^@]/u.test(word) ||
  HOST_AND_PATH.test(word);

/** The words of a text that are links, mail addresses or hosts with a path, and its phone numbers. */
const addressesOf = (text: string): readonly string[] => [
  ...text
    .split(/[\s"'<>()[\],;|]+/u)
    .map((word) => word.replace(/^[.:=]+/u, ""))
    .filter(isAddress),
  ...[...text.matchAll(PHONE)].map(([found]) => found),
];

const addressesIn = (
  value: Schema.Json,
  isWhere: boolean
): readonly string[] => {
  if (Predicate.isString(value)) {
    // Whoever opens a link drops these from its middle, so what follows them belongs to it.
    const text = value
      .replaceAll(/[\t\n\r]/gu, LINK.test(value.trim()) ? "" : " ")
      .trim();
    if (LINK.test(text) && (isWhere || !/\s/u.test(text))) {
      return [text];
    }
    const found = HOST_ALONE.test(text) ? [text] : addressesOf(text);
    return isWhere && text !== "" && !found.includes(text)
      ? [text, ...found]
      : found;
  }
  if (Predicate.isNumber(value)) {
    return isWhere ? [String(value)] : [];
  }
  if (isList(value)) {
    return value.flatMap((item) => addressesIn(item, isWhere));
  }
  return isObject(value)
    ? Object.entries(value).flatMap(([name, item]) =>
        addressesIn(item, isWhere || saysWhere(name))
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

/** A function's id; what is none is written so that it cannot pass for the line's own words. */
const idAs = (id: string, most: number) =>
  /^[\w:.-]+$/u.test(id) ? cut(id, most) : `"${cut(id, most)}"`;

const startsOn = ({ trigger }: Pick<Definition, "trigger">): string => {
  if (trigger.kind === "event") {
    return `on ${idAs(trigger.event, TRIGGER_SHOWN)}`;
  }
  return trigger.kind === "schedule"
    ? `at "${cut(`${trigger.at} ${trigger.timezone}`, TRIGGER_SHOWN)}"`
    : "by hand";
};

const LEFT_OUT = " Not shown: 9999 addresses, 9999 functions.".length;

/** `parts` after `label` while they fit in `room`, and how many did not. */
const listed = (
  label: string,
  parts: readonly string[],
  room: number,
  written: (part: string, most: number) => string
) => {
  let line = "";
  let shown = 0;
  for (const part of parts) {
    const before = line === "" ? ` ${label}: ` : `${line}, `;
    // The first is cut to what there is, so the line never names none.
    const most = shown === 0 ? room - before.length - 3 : PART_SHOWN;
    const next = `${before}${written(part, Math.min(most, PART_SHOWN))}`;
    if (next.length + 1 > room || most < 12) {
      break;
    }
    line = next;
    shown += 1;
  }
  return { left: parts.length - shown, line: line === "" ? "" : `${line}.` };
};

const addressAs = (address: string, most: number) =>
  `"${LINK.test(address) ? linkAs(address, most) : cut(address, most)}"`;

const counted = (count: number, one: string, more: string) =>
  count === 0 ? [] : [`${count} ${count === 1 ? one : more}`];

export const describeSaving = ({
  id,
  name,
  on,
  steps,
  trigger,
}: Pick<Definition, "name" | "steps" | "trigger"> & {
  readonly id?: string;
  readonly on?: boolean;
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
  const named = `"${cutEnd(name, NAME_SHOWN)}"`;
  const what =
    id === undefined
      ? `Save automation ${named}`
      : `Change automation ${idAs(id, 38)} to ${named}`;
  const turned = on === true ? " and switch it on" : " and switch it off";
  const start = `${what}${id === undefined || on === undefined ? "" : turned}, runs ${startsOn({ trigger })}.`;
  // Where it reaches comes first: that is what a person cannot guess from its name.
  const room = SHOWN - LEFT_OUT - start.length;
  const to = listed("Goes to", addresses, room, addressAs);
  const calls = listed("Calls", functions, room - to.line.length, idAs);
  const left = [
    ...counted(to.left, "address", "addresses"),
    ...counted(calls.left, "function", "functions"),
  ];
  const rest = left.length === 0 ? "" : ` Not shown: ${left.join(", ")}.`;
  return `${start}${to.line}${calls.line}${rest}`;
};
