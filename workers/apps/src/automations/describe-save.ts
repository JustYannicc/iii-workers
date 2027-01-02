// The one line a person reads before an agent saves an automation, switches one or starts one: what
// starts it, where it can reach, and what it calls. approval-gate shows 256 characters and cuts the rest without a word, so
// the line keeps to that itself and says how much it left out.
import { randomUUID } from "node:crypto";

import * as Predicate from "effect/Predicate";
import type * as Schema from "effect/Schema";
import { unseenInJson } from "person-approval/line";

import { everyStep, MOST_STEPS, startsChats } from "./definition.ts";
import type { Definition, Step } from "./definition.ts";
import { LINK } from "./links.ts";
import { calledBy } from "./next.ts";
import { readsInWords, readsPrivately } from "./private-reads.ts";
import { isList, isObject } from "./values.ts";
import { saysWhere } from "./where.ts";

/** What approval-gate shows of a description. */
export const SHOWN = 256;
const NAME_SHOWN = 30;
/** Its name is beside it. */
const ID_SHOWN = 24;
const TRIGGER_SHOWN = 48;
const PART_SHOWN = 60;

/**
 * On one line, with nothing in it that could pass for the line's own words, and what nobody sees by its
 * number. A backslash is doubled, as JSON has it, so none that was written reads as such a number.
 */
const plain = (text: string) =>
  unseenInJson(text.replaceAll(/[\t\n\r]/gu, " ").replaceAll("\\", "\\\\"))
    // A thousand at most in one go: a run of millions is more than the regex engine's stack holds.
    .replaceAll(/[\s"\p{C}]{1,1000}/gu, " ")
    .replaceAll(/ {2,}/gu, " ")
    .trim();

/** What a cut goes between: a character, one that stands by its number, or a doubled backslash. */
const PIECES = /\\u\{[\da-f]+\}|\\u[\da-f]{4}|\\\\|./gsu;

/** `\u{10ffff}` */
const LONGEST_PIECE = 10;

/** As many of the pieces as have room, one after the other. */
const fittingIn = (pieces: readonly string[], room: number) => {
  const fitting: string[] = [];
  let left = room;
  for (const piece of pieces) {
    left -= piece.length;
    if (left < 0) {
      break;
    }
    fitting.push(piece);
  }
  return fitting;
};

/** The start of what `plain` wrote, and as much of its end as `end` says. */
const cutPlain = (line: string, most: number, end: number) => {
  if (line.length <= most) {
    return line;
  }
  // A line can be millions long: without an end only its start is taken apart, no piece cut at `most`.
  const read = end === 0 ? line.slice(0, most + LONGEST_PIECE) : line;
  const pieces = read.match(PIECES) ?? [];
  const last = fittingIn(pieces.toReversed(), end).toReversed();
  return `${fittingIn(pieces, most - 1 - end).join("")}…${last.join("")}`;
};

/** How much of a text is read at its start: many times what a line shows. */
const MOST_READ = 4000;

/** Its start, and its end too: what an address leads to may stand there. */
const cut = (text: string, most: number) =>
  cutPlain(plain(text), most, Math.floor((most - 1) / 2));

/** Its start, on one line. A long text is cut before it is written out, and then says so in any case. */
export const cutEnd = (text: string, most: number) =>
  cutPlain(
    plain(text.length > MOST_READ ? `${text.slice(0, MOST_READ)}…` : text),
    most,
    0
  );

const SHORT = 24;
const PLACEHOLDER = /\{\{[^{}]*\}\}/gu;

/**
 * A text with a word in place of each `{{…}}`, so that it splits and parses as what a run makes of it
 * will, and the way back. The word is made anew, so no text can hold it already.
 */
const masked = (text: string) => {
  const mark = `z${randomUUID().replaceAll("-", "").slice(0, 12)}x`;
  const held: string[] = [];
  const words = text.replaceAll(PLACEHOLDER, (placeholder) => {
    held.push(placeholder);
    return `${mark}${held.length - 1}z`;
  });
  const back = new RegExp(`${mark}(\\d+)z`, "giu");
  return {
    /** What a run may leave empty before the text itself begins. */
    lead: new RegExp(`^(?:\\s*${mark}\\d+z)+\\s*`, "iu"),
    /** In a host a long placeholder is cut short, so that it pushes nothing out of sight. */
    unmaskShort: (part: string) =>
      part.replaceAll(back, (_word, index: string) => {
        const placeholder = held[Number(index)] ?? "";
        return placeholder.length > SHORT ? "{{…}}" : placeholder;
      }),
    unmask: (part: string) =>
      part.replaceAll(
        back,
        (_word, index: string) => held[Number(index)] ?? ""
      ),
    words,
  };
};

/** A link's scheme, the host it really leads to and what follows, read as whatever opens it does. */
const partsOf = (link: string) => {
  const whole = /^[/\\]{2}/u.test(link) ? `https:${link}` : link;
  if (URL.canParse(whole)) {
    const { hash, host, pathname, protocol, search } = new URL(whole);
    return { host, path: `${pathname}${search}${hash}`, scheme: protocol };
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

const HOST = String.raw`(?:(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*[a-z0-9]|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?`;
const HOST_AND_PATH = new RegExp(`^${HOST}/`, "iu");
/** A host and nothing else, as a whole argument: in a longer text it may be a file's name. */
const HOST_ALONE = new RegExp(`^${HOST}$`, "iu");
const PHONE = /\+\d[\d ()-]{6,}\d/gu;

/** An address as a person can judge it: a link by the host it really leads to, then what fits. */
const addressAs = (address: string, most: number) => {
  const { lead, unmask, unmaskShort, words } = masked(address);
  const link = words.replace(lead, "");
  if (!LINK.test(link)) {
    return `"${cut(address, most)}"`;
  }
  const { host, path, scheme } = partsOf(link);
  const before = link === words ? "" : "{{…}}";
  const start = plain(`${before}${unmaskShort(`${scheme}//${host}`)}`);
  const room = most - start.length;
  return room < 2
    ? `"${cutPlain(start, most, Math.floor((most - 1) / 2))}"`
    : `"${start}${cutEnd(unmask(path), room)}"`;
};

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

/**
 * The lines of a text, one that begins no link joined to the one before it: whoever opens a link drops
 * line breaks from its middle, so what follows them belongs to it.
 */
const linesOf = (words: string, lead: RegExp): readonly string[] => {
  const lines: string[][] = [];
  for (const line of words.split(/[\t\n\r]/u)) {
    const last = lines.at(-1);
    if (last === undefined || LINK.test(line.replace(lead, "").trim())) {
      lines.push([line]);
    } else if (line !== "") {
      last.push(line);
    }
  }
  return lines.map((parts) =>
    parts.join(LINK.test((parts[0] ?? "").replace(lead, "").trim()) ? "" : " ")
  );
};

const LINK_STARTS = /(?=https?:\/\/)/iu;
const WRITTEN_LINK = /^https?:\/\/[^\s"'<>()[\],;|]+/iu;

/** Every link written in a text, from its own scheme on, whatever stands around it. */
const writtenLinks = (value: string): readonly string[] =>
  value.split(LINK_STARTS).flatMap((part) => WRITTEN_LINK.exec(part) ?? []);

const addressesInText = (value: string, isWhere: boolean) => {
  const { lead, unmask, words } = masked(value);
  const found = linesOf(words, lead).flatMap((line) => {
    const text = line.trim();
    const bare = text.replace(lead, "");
    if (LINK.test(bare) && (isWhere || !/\s/u.test(text))) {
      return [text];
    }
    const inside = HOST_ALONE.test(bare) ? [text] : addressesOf(text);
    return isWhere && text !== "" && !inside.includes(text)
      ? [text, ...inside]
      : inside;
  });
  const named = found.map(unmask);
  // A run may go on with any written link, so none is left inside or behind another address.
  const inside = writtenLinks(value).filter(
    (link) => !named.some((address) => address.startsWith(link))
  );
  return [...named, ...inside];
};

const addressesIn = (
  value: Schema.Json,
  isWhere: boolean
): readonly string[] => {
  if (Predicate.isString(value)) {
    return addressesInText(value, isWhere);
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
  if (step.kind === "chat") {
    return [step.task, step.about];
  }
  if (step.kind === "ask") {
    return [step.question, ...step.options];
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
const UNREAD = "what it changes";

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
    // One that has room whole is shown however short; one cut to a few characters says nothing.
    const isWhole = next === `${before}${written(part, PART_SHOWN)}`;
    if (next.length + 1 > room || (most < 12 && !isWhole)) {
      break;
    }
    line = next;
    shown += 1;
  }
  return { left: parts.length - shown, line: line === "" ? "" : `${line}.` };
};

export const counted = (count: number, one: string, more: string) =>
  count === 0 ? [] : [`${count} ${count === 1 ? one : more}`];

const CHANGES_SHOWN = 90;

/** `start`, then where the steps reach, what they call and what changes, as far as there is room. */
const withReach = (
  start: string,
  /** Every text and value that may say where something goes. */
  texts: readonly Schema.Json[],
  calls: readonly string[],
  changes: readonly string[] | "unread" = []
): string => {
  const addresses = [
    ...new Set(texts.flatMap((text) => addressesIn(text, false))),
  ];
  // Where it reaches comes first: that is what a person cannot guess from its name.
  const room =
    SHOWN -
    LEFT_OUT -
    (changes.length === 0 ? 0 : `, ${UNREAD}`.length) -
    start.length;
  const known = changes === "unread" ? [] : changes;
  // The first address keeps its place whatever a change does.
  const first = listed("Goes to", addresses.slice(0, 1), room, addressAs);
  const changed = listed(
    "Changes",
    known,
    Math.min(room - first.line.length, CHANGES_SHOWN),
    // Whole or counted: cut, it could lose that something is gone, or which step it is about.
    (part) => part
  );
  const to = listed(
    "Goes to",
    addresses,
    room - changed.line.length,
    addressAs
  );
  const called = listed(
    "Calls",
    calls,
    room - changed.line.length - to.line.length,
    idAs
  );
  const left = [
    ...counted(to.left, "address", "addresses"),
    ...counted(called.left, "function", "functions"),
    ...counted(changed.left, "change", "changes"),
    ...(changes === "unread" ? [UNREAD] : []),
  ];
  const rest = left.length === 0 ? "" : ` Not shown: ${left.join(", ")}.`;
  return `${start}${to.line}${called.line}${changed.line}${rest}`;
};

/** That it reads mail and the like, and that it starts chats with an agent, in as many words as there is room for beside `start`. */
const withChats = (
  start: string,
  { steps, trigger }: Pick<Definition, "steps" | "trigger">,
  isChange = false
): string => {
  const isPrivate = readsPrivately(steps);
  const thinks = isPrivate && everyStep(steps).some((s) => s.kind === "think");
  const reads = `${start}${isPrivate ? ` Reads ${readsInWords({ steps, trigger })}, tells only you.` : ""}${thinks ? " The text goes to your model's company." : ""}`;
  if (!startsChats(steps)) {
    return reads;
  }
  const room =
    SHOWN - LEFT_OUT - (isChange ? `, ${UNREAD}`.length : 0) - reads.length;
  const said = " Starts chats with an agent that calls nothing.";
  return `${reads}${said.length <= room ? said : " Starts chats."}`;
};

const nameAs = (name: string) => `"${cutEnd(name, NAME_SHOWN)}"`;

type Kept = Pick<Definition, "name" | "steps" | "trigger"> & {
  readonly removed?: boolean;
  /** There while it is paused for starting too often. */
  readonly stoppedBecause?: string;
};

const RETURNS = " It comes back into the list.";

/** What the person is asked before an agent switches one: `undefined` when it could not be read. */
export const describeSwitching = (
  id: string,
  to: "off" | "on" | "remove",
  was: Kept | undefined
): string => {
  const named = was === undefined ? idAs(id, NAME_SHOWN) : nameAs(was.name);
  if (to === "off") {
    return `Switch off automation ${named}. Its runs under way end.${was?.removed === true ? RETURNS : ""}`;
  }
  if (to === "remove") {
    return `Take automation ${named} out of the list. Its runs under way end. It can come back.`;
  }
  return was === undefined
    ? `Switch on automation ${named}. Not shown: what starts it and what it does.`
    : withReach(
        withChats(
          `Switch on automation ${named}, runs ${startsOn(was)}.${was.removed === true ? RETURNS : ""}${was.stoppedBecause === undefined ? "" : " It was paused for starting too often."}`,
          was
        ),
        everyStep(was.steps).map(textsOf),
        calledBy(was.steps)
      );
};

/** The same before an agent starts one; `event` is what the agent hands its steps to read. */
export const describeRunning = (
  id: string,
  event: Schema.Json | undefined,
  was: Kept | undefined
): string => {
  const given = event === undefined ? "" : " with what the agent gives it";
  return was === undefined
    ? `Start automation ${idAs(id, NAME_SHOWN)} now${given}. Not shown: what it does.`
    : withReach(
        withChats(`Start automation ${nameAs(was.name)} now${given}.`, was),
        [
          ...(event === undefined ? [] : [event]),
          ...everyStep(was.steps).map(textsOf),
        ],
        calledBy(was.steps)
      );
};

/** Whether the line about it has room for all it reads, also as the longest one: the gate cuts the rest. */
export const hasRoomForReads = (
  definition: Pick<Definition, "name" | "steps" | "trigger">
): boolean =>
  !readsPrivately(definition.steps) ||
  withChats(
    `Change automation ${"x".repeat(ID_SHOWN)} to ${nameAs(definition.name)} and switch it off, runs ${startsOn(definition)}.`,
    definition,
    true
  ).length <=
    SHOWN - LEFT_OUT;

export const describeSaving = (
  {
    id,
    name,
    on,
    steps,
    trigger,
  }: Pick<Definition, "name" | "steps" | "trigger"> & {
    readonly id?: string;
    readonly on?: boolean;
  },
  /** What a change makes different, or that the one that is there could not be compared with. */
  changes: readonly string[] | "unread" = [],
  /** The functions it called before: what it calls anew is named first. */
  calledBefore: ReadonlySet<string> = new Set()
): string => {
  const all = everyStep(steps);
  if (all.length > MOST_STEPS) {
    // Reading them all would take longer than the gate waits, and save refuses it anyway.
    return `${id === undefined ? "Save" : "Change"} automation ${nameAs(name)} with ${all.length} steps: more than the ${MOST_STEPS} one may have, so it is refused even with your yes.`;
  }
  const functions = calledBy(steps);
  const what =
    id === undefined
      ? `Save automation ${nameAs(name)}`
      : `Change automation ${idAs(id, ID_SHOWN)} to ${nameAs(name)}`;
  const turned = on === true ? " and switch it on" : " and switch it off";
  return withReach(
    withChats(
      `${what}${id === undefined || on === undefined ? "" : turned}, runs ${startsOn({ trigger })}.`,
      { steps, trigger },
      changes.length > 0
    ),
    all.map(textsOf),
    [
      ...functions.filter((one) => !calledBefore.has(one)),
      ...functions.filter((one) => calledBefore.has(one)),
    ],
    changes
  );
};
