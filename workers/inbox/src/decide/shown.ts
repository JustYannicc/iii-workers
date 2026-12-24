// What the page can show of a held call, and why it may not offer Allow. An allow covers the whole
// call, so anything hidden, cut or not shown exactly takes Allow away.
import { Option, Predicate, Schema } from "effect";

import type { HeldCall } from "./gate.ts";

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
const CREDENTIALS = [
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
  /\bauthorization["']?\s{0,4}[:=]\s{0,4}["']?(?:[a-z]{1,16}\s{1,4})?[^\s"'&]{8,}/iu,
  /\bcookie["']?\s{0,4}:\s{0,4}["']?[^\s=;]{1,64}=/iu,
  /:\/\/[^\s/:@]*:[^\s/@]+@/u,
  /(?:passw(?:or)?d|passphrase|secret|token|api[-_]?key|access[-_]?key|private[-_]?key)["']?\s{0,4}[:=]\s{0,4}["']?[^\s"'&]{8,}/iu,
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
}

export interface Shown {
  readonly lines: readonly Line[];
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

/** The text with every such character written out, so the reader sees all of it. */
export const visible = (text: string) =>
  text.replaceAll(UNSEEN, (character) =>
    character === "\n" ? character : writtenOut(character)
  );

/** Spaces and line breaks nobody sees: at either end of a text, and spaces at the end of a line. */
const EDGES = /^[ \n]+|(?<![ \n])[ \n]+$|(?<! ) +(?=\n)/gu;

const isList = Schema.is(Schema.Array(Schema.Json));
const isRecord = Schema.is(Schema.JsonObject);

export const isCredential = (text: string) =>
  text === REDACTED || CREDENTIALS.some((pattern) => pattern.test(text));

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
  if (isCredential(text.slice(0, left + PAST_CUT))) {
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

/** A text as it is, unless it would then look like nothing or like another kind of value. */
const textOf = (value: Schema.Json) =>
  Predicate.isString(value) &&
  value.trim() !== "" &&
  Option.isNone(asJson(value))
    ? visible(value).replaceAll(EDGES, (edge) =>
        Array.from(edge, writtenOut).join("")
      )
    : visible(JSON.stringify(value, null, 2));

/**
 * A value's name, quoted when spaces or line breaks in it could be read past, and when it would
 * look like a quoted one.
 */
const nameOf = (name: string) =>
  visible(/^$|^"|\s/u.test(name) ? JSON.stringify(name) : name);

const linesOf = (value: Schema.Json): readonly Line[] => {
  if (isRecord(value)) {
    return Object.entries(value).map(([name, item]) => ({
      name: nameOf(name),
      text: textOf(item),
    }));
  }
  // No value of an object has a name with spaces outside quotes.
  return [{ name: "The value itself", text: textOf(value) }];
};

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
  const all =
    held.arguments === undefined
      ? []
      : linesOf(readable(held.arguments, { blocked, left: MOST_SHOWN }));
  for (const { name, text } of all) {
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
    lines.push({ name, text });
  }
  return { blocked: [...blocked], lines };
};
