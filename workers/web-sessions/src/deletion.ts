// What the approval of a deletion for good must hold beyond a spend's or a send's. The person
// cannot get back what goes, so it has to tell them something (never only an id), and a json write
// may send nothing they did not approve: a field nobody bound can widen what is deleted (`all`,
// an empty list of ids).
import { Option, Schema } from "effect";

import { commitsAt } from "./step-shape.ts";
import type { Step } from "./step-shape.ts";

/**
 * What shows nothing, though some of it counts as a letter (the Hangul fillers) or as a symbol (the
 * empty Braille pattern).
 */
const UNSEEN = /[\p{Default_Ignorable_Code_Point}\u2800]/gu;
const seen = (text: string) => text.replaceAll(UNSEEN, "");

/** Something to read: a letter, a digit, a mark or a symbol, not only spaces or what is unseen. */
const READABLE = /[\p{L}\p{N}\p{P}\p{S}]/u;
export const isReadable = (text: string): boolean => READABLE.test(seen(text));

/**
 * Ids as services write them: six digits or more, a UUID, a ULID, sixteen or more hex digits, or
 * sixteen or more of a token's characters with a capital, a small letter and a digit. Kept narrow,
 * since a thing can be called "1984" or "report-2024": a shorter id, such as a video's, passes.
 */
const BARE_IDS = [
  /^\d{6,}$/u,
  /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu,
  /^[\da-f]{16,}$/iu,
  /^(?=.*\d)[\dA-HJKMNP-TV-Z]{26}$/u,
  /^(?=.*\d)(?=.*[a-z])(?=.*[A-Z])[\w-]{16,}$/u,
];

/** Whether a text tells a person what goes: it holds a letter or a digit, and is no bare id. */
export const tellsWhat = (text: string): boolean => {
  const words = seen(text).trim();
  return /[\p{L}\p{N}]/u.test(words) && !BARE_IDS.some((id) => id.test(words));
};

export const JsonList = Schema.Array(Schema.Json);
export const JsonRecord = Schema.Record(Schema.String, Schema.Json);

/** One value a request holds, by where; `empty` for a null, an empty list or an empty object. */
interface Held {
  readonly empty: boolean;
  readonly place: string;
}

/** What a list or an object holds, by key; undefined for a text, a number or a boolean. */
const entriesOf = (
  value: Schema.Json
): readonly (readonly [string, Schema.Json])[] | undefined => {
  if (value === null) {
    return [];
  }
  const list = Schema.decodeUnknownOption(JsonList)(value);
  if (Option.isSome(list)) {
    return list.value.map((item, index) => [String(index), item]);
  }
  const record = Schema.decodeUnknownOption(JsonRecord)(value);
  return Option.isSome(record) ? Object.entries(record.value) : undefined;
};

/** Every value in a body, by its JSON pointer. */
const heldIn = (value: Schema.Json, place: string): Held[] => {
  const entries = entriesOf(value) ?? [];
  return entries.length === 0
    ? [{ empty: entriesOf(value) !== undefined, place }]
    : entries.flatMap(([key, item]) =>
        heldIn(
          item,
          `${place}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`
        )
      );
};

/**
 * Every key of the objects in a value a deletion binds. A key can be what goes
 * (`{ "<id>": true }`), so it has to be among the approved arguments as a value has.
 */
export const keysIn = (value: Schema.Json): string[] => {
  const entries = entriesOf(value) ?? [];
  const isList = Option.isSome(Schema.decodeUnknownOption(JsonList)(value));
  return entries.flatMap(([key, item]) => [
    ...(isList ? [] : [key]),
    ...keysIn(item),
  ]);
};

/** A body that says nothing: `{}`. An empty list is not one, since it can mean all. */
const saysNothing = (body: Schema.Json) =>
  Option.exists(
    Schema.decodeUnknownOption(JsonRecord)(body),
    (record) => Object.keys(record).length === 0
  );

/** The parts of a json write that can hold a value. */
interface Request {
  readonly binds: Readonly<Record<string, Schema.Json>>;
  readonly body?: Schema.Json;
  readonly fixed?: readonly string[] | undefined;
  readonly params?: Readonly<Record<string, string>>;
  readonly query?: Readonly<Record<string, string>>;
}

/**
 * The places of a json write that hold what the person did not approve: neither bound nor said to be
 * `fixed`, which is the author's word alone. A bind over a null, an empty list or an empty object
 * covers nothing, since it holds no fact to compare. A body that is `{}` as a whole holds nothing.
 */
export const unapprovedPlaces = ({
  binds,
  body,
  fixed = [],
  params = {},
  query = {},
}: Request): string[] => {
  const held: Held[] = [
    ...(body === undefined || saysNothing(body) ? [] : heldIn(body, "")),
    ...Object.keys(query).map((name) => ({ empty: false, place: `?${name}` })),
    ...Object.keys(params).map((name) => ({
      empty: false,
      place: `{${name}}`,
    })),
  ];
  const bound = Object.keys(binds);
  const isBound = ({ empty, place }: Held) =>
    !empty &&
    bound.some((bind) => place === bind || place.startsWith(`${bind}/`));
  return held.flatMap((value) =>
    isBound(value) || fixed.includes(value.place) ? [] : [value.place]
  );
};

/**
 * The first step of a deletion, from its commit on, that sends a request of its own instead of
 * acting on the page the person's facts were read from: nothing compares what it sends with what
 * they approved. A json call that is not a GET, or an address whose opening is the commit.
 */
export const unreadRequest = (steps: readonly Step[]): number | undefined => {
  const [commit = steps.length] = commitsAt(steps);
  const at = steps.findIndex(
    (step, index) =>
      index >= commit &&
      ((step.do === "json" && step.method !== "GET") ||
        (step.do === "go" && step.commits === true))
  );
  return at === -1 ? undefined : at;
};
