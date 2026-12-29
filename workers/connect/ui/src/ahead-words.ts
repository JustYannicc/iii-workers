// What the page says of an input a worker asked for ahead. Whom it is for has an email in its name
// mostly, and everything names it so. On a stream or a shared screen (`live`) a line is drawn covered
// (one-flow/covered.tsx), and a question, a button and what is said aloud leave it out.
import { isPersonal, personalParts } from "./personal.ts";
import type { InputRow } from "./suites.ts";

/** What a worker asked for ahead: whom it is for, whether it is given, and until when. */
export type AheadRow = NonNullable<InputRow["ahead"]>;

const HALF = /[\uD800-\uDBFF]$/u;

/** As much of a name as one line of the page takes. */
const MOST = 80;

/**
 * Whom it is for, as the service has them: "Bo Lee (bo@example.com)". Two people can have one name,
 * so where it is too long the name is cut and the address never is.
 */
export const whomShown = (name: string): string => {
  if (name.length <= MOST) {
    return name;
  }
  const at = name.lastIndexOf(" (");
  // An address that is cut looks like none any more, and would stand there uncovered.
  if (isPersonal(at === -1 ? name : name.slice(0, at))) {
    return name;
  }
  const address = at === -1 ? "" : name.slice(at);
  const room = Math.max(MOST - address.length - 1, 1);
  // Never half of a character that takes two places.
  const cut = name
    .slice(0, at === -1 ? room : Math.min(at, room))
    .replace(HALF, "");
  return `${cut.trimEnd()}…${address}`;
};

const READABLE = /[\p{L}\p{N}]/u;
/** Brackets with nothing left in them. */
const EMPTY = /\s*[(<[]\s*[)>\]]/gu;

/** Whom it is for without their email or phone number; none where the name is nothing else. */
export const whomAloud = (name: string): string | undefined => {
  const left = personalParts(whomShown(name))
    .flatMap(({ text, what }) => (what === undefined ? [text] : []))
    .join("")
    .replaceAll(EMPTY, "")
    .trim();
  return READABLE.test(left) ? left : undefined;
};

/** Whom it is for, where that is said or stands on a button: live without their email. */
const aloudFor = ({ for: whom }: AheadRow, live: boolean): string => {
  const say = live ? whomAloud : whomShown;
  const said = whom === undefined ? undefined : say(whom.name);
  return said === undefined ? "" : ` for ${said}`;
};

/** An email in brackets at the end of a name. */
const IN_BRACKETS = / \((?<inside>[^()]*)\)$/u;

/**
 * The name for a line that is drawn covered: "Bo Lee bo@example.com". Brackets would stand around the
 * cover, wide apart, and on a phone the last one alone on a line.
 */
const whomDrawn = (name: string): string => {
  const shown = whomShown(name);
  const found = IN_BRACKETS.exec(shown);
  const inside = found?.groups?.inside ?? "";
  return found !== null && isPersonal(inside)
    ? `${shown.slice(0, found.index)} ${inside}`
    : shown;
};

const forWhom = ({ for: whom }: AheadRow, live: boolean): string => {
  const draw = live ? whomDrawn : whomShown;
  return whom === undefined ? "" : ` for ${draw(whom.name)}`;
};

const neededOf = ({ called, label }: InputRow): string =>
  called?.needed ?? `“${label}”`;

/** What is asked for, on a button: "a new password for Bo Lee". */
export const askedAloud = (
  input: InputRow,
  ahead: AheadRow,
  live: boolean
): string => `${neededOf(input)}${aloudFor(ahead, live)}`;

/** The line under an account that works, while something is asked for ahead. */
export const aheadLine = (
  input: InputRow,
  ahead: AheadRow,
  live: boolean
): string => {
  const needs = neededOf(input);
  if (ahead.refused !== true) {
    return `iii needs ${needs}${forWhom(ahead, live)}.`;
  }
  const last =
    input.called === undefined
      ? "what you gave last"
      : `the last ${input.called.last}`;
  return `${input.serviceName} refused ${last}. iii needs another${forWhom(ahead, live)}.`;
};

/** What stands beside the field, so that nobody wonders later where it went. */
export const howLong = (input: InputRow): string | undefined => {
  if (!input.once) {
    return undefined;
  }
  return input.ahead?.for === undefined
    ? "It's used once, then forgotten."
    : "It's used once, then forgotten. If nothing uses it within an hour, it's forgotten too.";
};

const timeOf = (until: string): string =>
  new Date(until).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });

/** One that is given, in the list of what is saved: "New password for Bo Lee …". */
export const savedAhead = (
  name: string,
  ahead: AheadRow,
  live: boolean
): string => `${name}${forWhom(ahead, live)}`;

/** On the small line under it. */
export const savedUntil = ({ until }: AheadRow): string =>
  `Saved until ${timeOf(until)}.`;

/** An input by its name, on a button or in what the page says aloud: also whose, live without their email. */
export const inputAloud = (
  name: string,
  { ahead }: Pick<InputRow, "ahead">,
  live: boolean
): string => (ahead === undefined ? name : `${name}${aloudFor(ahead, live)}`);

/**
 * Whom it is for, in a question: with their email, since nobody should have to guess there. `live`:
 * on a stream or a shared screen, without it.
 */
const inQuestionFor = ({ for: whom }: AheadRow, live: boolean): string => {
  if (whom === undefined) {
    return "";
  }
  const named = live ? whomAloud(whom.name) : whomShown(whom.name);
  return ` for ${named ?? "somebody whose email is hidden"}`;
};

/** What the dialog that asks for one is called. */
export const askTitle = (
  input: InputRow,
  ahead: AheadRow,
  live: boolean
): string => {
  const whom = inQuestionFor(ahead, live);
  return ahead.given === true
    ? `Replace “${input.label}”${whom}`
    : `Give ${neededOf(input)}${whom}`;
};

/** What the question before one is deleted is called. */
export const deleteTitle = (
  name: string,
  { ahead }: Pick<InputRow, "ahead">,
  live: boolean
): string =>
  `Delete “${name}”${ahead === undefined ? "" : inQuestionFor(ahead, live)}?`;
