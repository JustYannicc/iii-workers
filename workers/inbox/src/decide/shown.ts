// What the page can show of a held call, and why it may not offer Allow. An allow covers the whole
// call, so anything hidden, cut or not shown exactly takes Allow away.
import { Option, Predicate, Schema } from "effect";

import type { HeldCall } from "./gate.ts";
import { oddLettersMarked } from "./odd-letters.ts";
import { doubtIn, isReference, nextLine } from "./secrets-in-text.ts";
import type { Doubt } from "./secrets-in-text.ts";

/** What approval-gate puts in place of a value under a credential's name. */
const REDACTED = "<redacted>";
export const HIDDEN = "[hidden: looks like a credential]";
const CUT = "[cut: too long to show]";
/** The most text of one call the page shows. */
export const MOST_SHOWN = 100_000;
/** The most it may grow to with quotes, brackets and written-out characters. */
const MOST_WRITTEN = 4 * MOST_SHOWN;
/** How far past a cut to look, so a credential the cut goes through is still known as one. */
const PAST_CUT = 4096;
const MOST_DEPTH = 32;

/**
 * How credentials look when found inside a text, whatever the name beside it. An agent chooses the
 * text, so each must take time in proportion to its length: a repeat starts at one place in a run
 * of the characters it takes, never at each of them.
 */
const KNOWN_KEYS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/u,
  /\b(?:sk|pk|rk)[-_](?:live|test|proj|ant)[-_][\w-]{8,}/u,
  /\bsk-[\w-]{20,}/u,
  /\bgh[pousr]_\w{20,}|\bgithub_pat_\w{20,}|\bglpat-[\w-]{16,}/u,
  /\bxox[abeoprs]-[\w-]{10,}/u,
  /\bxapp-[\w-]{10,}|\bnpm_\w{20,}|\btskey-[\w-]{10,}/u,
  /\bA[KS]IA[\dA-Z]{16}\b|\bAIza[\w-]{30,}|\bya29\.[\w-]{10,}/u,
  /(?<![\w-])eyJ[\w-]{8,}\.[\w-]{8,}\./u,
  // Words alone ("basic responsibilities") are no credential: one has a digit, a sign or mixed case.
  /\b(?:[Bb]earer|BEARER|[Bb]asic|BASIC)\s+(?=\S*(?:[\d+/=]|[a-z][A-Z]))[\w+/.=-]{16,}/u,
  /\bcookie["']?\s{0,4}:\s{0,4}["']?[^\s=;]{1,64}=/iu,
  /:\/\/[^\s/:@]*:[^\s/@]+@/u,
];
/** Something given to a credential's name, and the quote that ends the name, if any. */
const GIVEN = [
  /\bauthorization(?<quote>["']?)\s{0,4}[:=]\s{0,4}(?=["']?(?:[a-z]{1,16}\s{1,4})?[^\s"'&]{8})/giu,
  /(?:passw(?:or)?d|passphrase|secret|token|api[-_]?key|access[-_]?key|private[-_]?key)(?<quote>["']?)\s{0,4}[:=]\s{0,4}(?=["']?[^\s"'&]{8})/giu,
];

export type Blocked =
  | "credential"
  | "cut"
  | "folder"
  | "number"
  | "question"
  | "not_held"
  | "rewritten"
  | "started";

export interface Line {
  readonly name: string;
  readonly text: string;
  /** How much of it there is as it would be sent, for a text of several lines or a long one. */
  readonly size?: { readonly characters: number; readonly lines: number };
}

export type Notable = "break" | "gap" | "letters" | "right_to_left" | "unseen";

export interface Shown {
  readonly lines: readonly Line[];
  /** What is easily read past, though the text marks it where it stands. */
  readonly notable: readonly Notable[];
  /** Why Allow is not offered; empty when the person sees exactly what would run. */
  readonly blocked: readonly Blocked[];
}

/**
 * Characters a reader cannot see or cannot tell from a plain space, or that reorder the text
 * around them. One is left as it is: the
 * mark that gives an emoji its colours, straight after that emoji.
 */
const UNSEEN =
  /(?!(?<=\p{Extended_Pictographic})\u{FE0F})(?! )[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Z}\p{Default_Ignorable_Code_Point}\u{2800}\u{FFFC}\u{1D159}]/gu;

const writtenOut = (character: string) =>
  `[U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}]`;

/** What the page itself writes, in a text somebody else chose: its bracket is written out, so it is not taken for the page's. */
const LIKE_A_MARK = /\[(?=U\+[\dA-F]{4,6}\]|\d+ spaces\])/gu;
const marked = (text: string) =>
  oddLettersMarked(text.replaceAll(LIKE_A_MARK, "[U+005B]"));
const written = (text: string) =>
  text.replaceAll(UNSEEN, (character) =>
    character === "\n" ? character : writtenOut(character)
  );

/** The text with every such character written out and each letter that passes for another marked. */
export const visible = (text: string) => written(marked(text));

/** So many spaces that what follows them is not seen to belong to the line, or not seen at all. */
const GAP = /(?<=[^ \n]) {8,}|(?<=^|\n) {65,}/gu;
const gapsCounted = (text: string) =>
  text.replaceAll(GAP, (gap) => ` [${gap.length} spaces] `);

/** Spaces and line breaks nobody sees: at either end of a text, and spaces at the end of a line. */
const EDGES = /^ +|(?<![ \n])[ \n]+$|(?<! ) +(?=\n)/gu;

const isList = Schema.is(Schema.Array(Schema.Json));
const isRecord = Schema.is(Schema.JsonObject);

/** What hides a text that is decided on, and where in it that starts. */
export interface Secret {
  readonly at: number;
  /** "known": it looks like one. "value": it is given to a credential's name. Else why that may be one. */
  readonly why: Doubt | "known" | "value";
}

const knownKeyIn = (text: string): Secret | undefined => {
  if (text === REDACTED) {
    return { at: 0, why: "known" };
  }
  const found = KNOWN_KEYS.find((pattern) => pattern.test(text));
  return found === undefined
    ? undefined
    : { at: text.search(found), why: "known" };
};

/** Also a line that only says where a credential comes from: for a list, where nothing is decided. */
export const isCredential = (text: string) =>
  knownKeyIn(text) !== undefined ||
  GIVEN.some((pattern) => text.search(pattern) !== -1);

/** One that stands in a text that is decided on, and is not only the way to one. */
export const secretIn = (text: string): Secret | undefined => {
  const known = knownKeyIn(text);
  if (known !== undefined) {
    return known;
  }
  // An agent can give a thousand values on one line: each line's words are read once.
  const doubts = new Map<number, Doubt | undefined>();
  for (const pattern of GIVEN) {
    for (const { 0: name, groups, index } of text.matchAll(pattern)) {
      const from = index + name.length;
      const start = text.lastIndexOf("\n", from - 1) + 1;
      const end = text.indexOf("\n", from);
      const line = text.slice(start, end === -1 ? undefined : end);
      if (!doubts.has(start)) {
        doubts.set(start, doubtIn(line));
      }
      const doubt = doubts.get(start);
      if (doubt !== undefined) {
        return { at: index, why: doubt };
      }
      if (
        !isReference({
          after: line.slice(from - start),
          isKeyQuoted: (groups?.quote ?? "") !== "",
          next: end === -1 ? "" : nextLine(text, end + 1),
        })
      ) {
        return { at: index, why: "value" };
      }
    }
  }
  return undefined;
};

/** What keeps a call from being shown whole, and how much text may still be shown of it. */
interface Reading {
  readonly blocked: Set<Blocked>;
  left: number;
}

const readableText = (text: string, reading: Reading) => {
  const { blocked, left } = reading;
  if (left <= 0) {
    blocked.add("cut");
    return CUT;
  }
  if (secretIn(text.slice(0, left + PAST_CUT)) !== undefined) {
    blocked.add("credential");
    return HIDDEN;
  }
  reading.left -= text.length;
  if (text.length > left) {
    blocked.add("cut");
    return `${text.slice(0, left)}\n${CUT}`;
  }
  return text;
};

/** The value with every credential hidden, noting in `reading` what keeps it from being whole. */
const readable = (
  value: Schema.Json,
  reading: Reading,
  depth = 0
): Schema.Json => {
  const { blocked } = reading;
  if (depth > MOST_DEPTH) {
    blocked.add("cut");
    return "[cut: nested too deep]";
  }
  if (Predicate.isString(value)) {
    return readableText(value, reading);
  }
  if (Predicate.isNumber(value)) {
    // A larger whole number reached this worker rounded, so it is not the one that would be sent.
    if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
      blocked.add("number");
    }
    return value;
  }
  if (isList(value)) {
    return value.map((item) => readable(item, reading, depth + 1));
  }
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        readableText(key, reading),
        readable(item, reading, depth + 1),
      ])
    );
  }
  return value;
};

const asJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown)
);

/** The same value with each text in it marked, before quotes and `\n` stand beside its letters. */
const markedIn = (value: Schema.Json): Schema.Json => {
  if (Predicate.isString(value)) {
    return marked(value);
  }
  if (isList(value)) {
    return value.map(markedIn);
  }
  return isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).map(([name, item]) => [
          marked(name),
          markedIn(item),
        ])
      )
    : value;
};

/** A text as it is, unless it would then look like nothing or like another kind of value. */
const textOf = (value: Schema.Json) =>
  Predicate.isString(value) &&
  value.trim() !== "" &&
  Option.isNone(asJson(value))
    ? gapsCounted(
        visible(value).replaceAll(EDGES, (edge) =>
          Array.from(edge, writtenOut).join("")
        )
      )
    : gapsCounted(written(JSON.stringify(markedIn(value), null, 2)));

/**
 * A value's name, quoted when spaces or line breaks in it could be read past, and when it would
 * look like a quoted one.
 */
const nameOf = (name: string) =>
  gapsCounted(
    written(
      /^$|^"|\s/u.test(name) ? JSON.stringify(marked(name)) : marked(name)
    )
  );

const LONG = 500;
const sizeOf = (value: Schema.Json): Pick<Line, "size"> => {
  if (!Predicate.isString(value)) {
    return {};
  }
  const characters = value.match(/./gsu)?.length ?? 0;
  // Line breaks that end a text are written at the end of its last line.
  const lines = value.replace(/(?<!\n)\n+$/u, "").split("\n").length;
  return lines > 1 || characters > LONG ? { size: { characters, lines } } : {};
};

const lineOf = (name: string, value: Schema.Json): Line => ({
  name,
  text: textOf(value),
  ...sizeOf(value),
});

/** No value of an object has a name with spaces outside quotes. */
const UNNAMED = "The value itself";
const linesOf = (value: Schema.Json): readonly Line[] =>
  isRecord(value)
    ? Object.entries(value).map(([name, item]) => lineOf(nameOf(name), item))
    : [lineOf(UNNAMED, value)];

/** A function's name or its namespace. Not `said`: "onepassword::logins::find" looks like a credential to it. */
export const onOneLine = (name: string) => visible(name).replaceAll("\n", " ");

/** A line a worker wrote about the call: a credential in it is hidden like any other. */
export const said = (text: string) =>
  isCredential(text) ? HIDDEN : onOneLine(text);

/** The most of a name someone else chose: what follows it stays in sight. */
const MOST_NAME = /^.{0,120}/su;

/** A line cut where it is long, visibly. */
export const cut = (line: string) => {
  const [start = ""] = MOST_NAME.exec(line) ?? [];
  return start.length < line.length ? `${start} ${CUT}` : line;
};

/** A name whoever asks gave itself, on one line, cut where it is long. */
export const nameGiven = (name: string) =>
  // The page puts it in quotes, which it must not seem to close.
  cut(said(name).replaceAll(/[“”]/gu, '"'));

/** What of it stands in the values and their names, as they would be sent. */
const notableIn = (value: Schema.Json): readonly Notable[] => {
  const texts: string[] = [];
  const gather = (each: Schema.Json) => {
    if (Predicate.isString(each)) {
      texts.push(each);
    } else if (isList(each)) {
      for (const item of each) {
        gather(item);
      }
    } else if (isRecord(each)) {
      for (const [name, item] of Object.entries(each)) {
        texts.push(name);
        gather(item);
      }
    }
  };
  gather(value);
  const is: Readonly<Record<Notable, (text: string) => boolean>> = {
    break: (text) => /[\v\f\r\u{85}\u{2028}\u{2029}]/u.test(text),
    gap: (text) => text.search(GAP) !== -1,
    letters: (text) => oddLettersMarked(text) !== text,
    right_to_left: (text) =>
      /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u.test(
        text
      ),
    unseen: (text) => text.replaceAll(/[\n\t]/gu, "").search(UNSEEN) !== -1,
  };
  return (
    ["letters", "break", "unseen", "right_to_left", "gap"] as const
  ).filter((each) => texts.some(is[each]));
};

export const shownOf = (held: HeldCall): Shown => {
  const blocked = new Set<Blocked>();
  if (held.kind !== "function") {
    blocked.add("folder");
  } else if (held.access_request !== undefined) {
    // The gate writes a folder only on a folder request, so something else wrote this one.
    blocked.add("rewritten");
  }
  if (held.about !== undefined && held.about !== "call") {
    // This page knows no other question, so an Allow could mean more than it shows.
    blocked.add("question");
  }
  if (held.approved === true) {
    blocked.add("started");
  }
  // The gate keeps no copy of a folder request, and says so only of one that took a call's place.
  const isUnheld =
    held.kind === "function"
      ? held.held_by_gate !== true || held.arguments === undefined
      : held.held_by_gate === false;
  if (isUnheld) {
    blocked.add("not_held");
  }
  const lines: Line[] = [];
  let left = MOST_WRITTEN;
  const values =
    held.arguments === undefined
      ? undefined
      : readable(held.arguments, { blocked, left: MOST_SHOWN });
  const all = values === undefined ? [] : linesOf(values);
  for (const { name, size: sent, text } of all) {
    const size = name.length + text.length;
    if (size > left) {
      blocked.add("cut");
      lines.push({
        name: name.slice(0, left),
        text: `${text.slice(0, Math.max(0, left - name.length))}\n${CUT}`,
      });
      break;
    }
    left -= size;
    lines.push({ name, text, ...(sent !== undefined && { size: sent }) });
  }
  return {
    blocked: [...blocked],
    lines,
    notable: values === undefined ? [] : notableIn(values),
  };
};
