// Filling `{{path}}` in a step's texts from what the run knows, and judging a condition. Pure.
import * as Predicate from "effect/Predicate";
import type * as Schema from "effect/Schema";

import type { Condition } from "./definition.ts";

/** What a run knows by name: `event`, each finished step, and the items it is inside of. */
export type Known = ReadonlyMap<string, Schema.Json>;

export type Filled =
  | { readonly ok: true; readonly value: Schema.Json }
  | { readonly ok: false; readonly missing: string };

/** A path a text names. */
export interface Named {
  readonly path: string;
  /** Written `{{path?}}`: it may be missing. */
  readonly optional: boolean;
}

/** What stands between braces is read in code: one pattern for all of it can take minutes to fail. */
const PLACEHOLDER = /\{\{(?<inside>[^{}]*)\}\}/gu;
const ONLY = /^\{\{(?<inside>[^{}]*)\}\}$/u;

interface Placeholder extends Named {
  readonly as: "date" | "time" | undefined;
}

const readInside = (inside: string): Placeholder | undefined => {
  const [left = "", as, ...more] = inside.split("|").map((part) => part.trim());
  const optional = left.endsWith("?");
  const path = (optional ? left.slice(0, -1) : left).trim();
  const isRight =
    more.length === 0 &&
    path !== "" &&
    !path.includes("?") &&
    (as === undefined || as === "date" || as === "time");
  return isRight ? { as, optional, path } : undefined;
};

export const isList = (
  value: Schema.Json | undefined
): value is readonly Schema.Json[] => Array.isArray(value);

export const isObject = (
  value: Schema.Json | undefined
): value is Readonly<Record<string, Schema.Json>> =>
  Predicate.isObject(value) && !isList(value);

const child = (
  value: Schema.Json | undefined,
  key: string
): Schema.Json | undefined => {
  if (isList(value)) {
    return /^\d+$/u.test(key) ? value[Number(key)] : undefined;
  }
  return isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;
};

/** The value at `mail.from.0`, or undefined where there is none. */
export const lookUp = (known: Known, path: string): Schema.Json | undefined => {
  const [root = "", ...rest] = path.split(".");
  let value = known.get(root);
  for (const key of rest) {
    value = child(value, key);
  }
  return value;
};

/** Every text in a value. */
const textsIn = (value: Schema.Json): readonly string[] => {
  if (Predicate.isString(value)) {
    return [value];
  }
  if (isList(value)) {
    return value.flatMap(textsIn);
  }
  return isObject(value) ? Object.values(value).flatMap(textsIn) : [];
};

const insidesIn = (value: Schema.Json): readonly string[] =>
  textsIn(value).flatMap((text) =>
    [...text.matchAll(PLACEHOLDER)].map(({ groups }) => groups?.inside ?? "")
  );

/** Every path a value names. */
export const pathsIn = (value: Schema.Json): readonly Named[] =>
  insidesIn(value).flatMap((inside) => {
    const read = readInside(inside);
    return read === undefined
      ? []
      : [{ optional: read.optional, path: read.path }];
  });

/** What stands in `{{…}}` and is no path, so it would be sent as it is written. */
export const unreadIn = (value: Schema.Json): readonly string[] =>
  insidesIn(value).filter((inside) => readInside(inside) === undefined);

/** A value inside a text: a text as it is, anything else as JSON, with blanks between its fields. */
export const asText = (value: Schema.Json): string =>
  Predicate.isString(value)
    ? value
    : JSON.stringify(value, null, 1).replaceAll(/\n */gu, " ");

const onlyIn = (text: string): Placeholder | undefined => {
  const inside = ONLY.exec(text)?.groups?.inside;
  return inside === undefined ? undefined : readInside(inside);
};

/** Whether a text is one `{{path}}` and nothing else, so that it becomes the value itself. */
export const isOnePath = (text: string): boolean => onlyIn(text) !== undefined;

/** The date or the time of a timestamp, on the clock it is written in; anything else as it is. */
const partOf = (value: Schema.Json, as: string | undefined): Schema.Json => {
  const stamp = Predicate.isString(value)
    ? /^(?<date>\d{4}-\d{2}-\d{2})(?:T(?<time>\d{2}:\d{2}))?/u.exec(value)
    : null;
  return as === undefined ? value : (stamp?.groups?.[as] ?? value);
};

/** A part of a filled text: as the automation has it written, or put there by a run. */
export interface Piece {
  readonly isWritten: boolean;
  readonly text: string;
}

/** Makes one text of its parts. */
export type Join = (pieces: readonly Piece[]) => string;

const plainly: Join = (pieces) => pieces.map(({ text }) => text).join("");

const fillText = (text: string, known: Known, join: Join): Filled => {
  const only = onlyIn(text);
  if (only !== undefined) {
    const value = lookUp(known, only.path);
    if (value !== undefined) {
      return { ok: true, value: partOf(value, only.as) };
    }
    return only.optional
      ? { ok: true, value: null }
      : { missing: only.path, ok: false };
  }
  const pieces: Piece[] = [];
  let at = 0;
  for (const match of text.matchAll(PLACEHOLDER)) {
    const read = readInside(match.groups?.inside ?? "");
    if (read !== undefined) {
      const found = lookUp(known, read.path) ?? null;
      if (found === null && !read.optional) {
        return { missing: read.path, ok: false };
      }
      pieces.push(
        { isWritten: true, text: text.slice(at, match.index) },
        {
          isWritten: false,
          text: found === null ? "" : asText(partOf(found, read.as)),
        }
      );
      at = match.index + match[0].length;
    }
  }
  pieces.push({ isWritten: true, text: text.slice(at) });
  return { ok: true, value: join(pieces) };
};

/** `value` with every `{{path}}` in it filled; what comes in from a run is never filled again. */
export const fill = (
  value: Schema.Json,
  known: Known,
  join: Join = plainly
): Filled => {
  if (Predicate.isString(value)) {
    return fillText(value, known, join);
  }
  if (isList(value)) {
    const items: Schema.Json[] = [];
    for (const item of value) {
      const filled = fill(item, known, join);
      if (!filled.ok) {
        return filled;
      }
      items.push(filled.value);
    }
    return { ok: true, value: items };
  }
  if (isObject(value)) {
    const entries: [string, Schema.Json][] = [];
    for (const [key, item] of Object.entries(value)) {
      const filled = fill(item, known, join);
      if (!filled.ok) {
        return filled;
      }
      entries.push([key, filled.value]);
    }
    return { ok: true, value: Object.fromEntries(entries) };
  }
  return { ok: true, value };
};

/** `value` with every `{{path}}` in it one that may be missing. */
export const mayLack = (value: Schema.Json): Schema.Json => {
  if (Predicate.isString(value)) {
    return value.replaceAll(PLACEHOLDER, (whole: string, inside: string) => {
      const read = readInside(inside);
      if (read === undefined || read.optional) {
        return whole;
      }
      return `{{${read.path}?${read.as === undefined ? "" : `|${read.as}`}}}`;
    });
  }
  if (isList(value)) {
    return value.map(mayLack);
  }
  return isObject(value)
    ? Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, mayLack(item)])
      )
    : value;
};

/** Equal as JSON, whatever the order of an object's keys. */
const same = (a: Schema.Json, b: Schema.Json): boolean => {
  if (isList(a) && isList(b)) {
    return (
      a.length === b.length &&
      a.every((item, index) => same(item, b[index] ?? null))
    );
  }
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every(
        (key) => Object.hasOwn(b, key) && same(a[key] ?? null, b[key] ?? null)
      )
    );
  }
  return a === b;
};

const isEmpty = (value: Schema.Json): boolean =>
  value === null || value === "" || (isList(value) && value.length === 0);

const has = (value: Schema.Json, wanted: string): boolean => {
  if (isList(value)) {
    return value.some(
      (item) =>
        Predicate.isString(item) && item.toLowerCase() === wanted.toLowerCase()
    );
  }
  return (
    Predicate.isString(value) &&
    value.toLowerCase().includes(wanted.toLowerCase())
  );
};

const asNumber = (value: Schema.Json): number => {
  if (Predicate.isNumber(value)) {
    return value;
  }
  return Predicate.isString(value) && value.trim() !== ""
    ? Number(value)
    : Number.NaN;
};

export type Judged =
  | { readonly ok: true; readonly holds: boolean }
  | { readonly ok: false; readonly missing: string };

const compare = (condition: Condition, value: Schema.Json): boolean =>
  (condition.is === undefined || same(value, condition.is)) &&
  (condition.isNot === undefined || !same(value, condition.isNot)) &&
  (condition.contains === undefined || has(value, condition.contains)) &&
  (condition.above === undefined || asNumber(value) > condition.above) &&
  (condition.below === undefined || asNumber(value) < condition.below) &&
  (condition.exists === undefined || condition.exists === !isEmpty(value));

const TESTS = ["contains", "is", "isNot"] as const;

/** What the value is compared with, filled: it may name something the run knows too. */
const wantedOf = (condition: Condition, known: Known) => {
  const wanted: Record<string, Schema.Json> = {};
  for (const test of TESTS) {
    const against = condition[test];
    if (against !== undefined) {
      const filled = fill(against, known);
      if (!filled.ok) {
        return filled;
      }
      wanted[test] = test === "contains" ? asText(filled.value) : filled.value;
    }
  }
  return { ok: true, wanted } as const;
};

/** Whether a condition holds. `exists` may ask about something missing; every other test may not. */
export const judge = (condition: Condition, known: Known): Judged => {
  const several = condition.all ?? condition.any;
  if (several !== undefined) {
    // `all` is settled by the first that does not hold, `any` by the first that does.
    const settledBy = condition.all === undefined;
    for (const inner of several) {
      const judged = judge(inner, known);
      if (!judged.ok || judged.holds === settledBy) {
        return judged;
      }
    }
    return { holds: !settledBy, ok: true };
  }
  const filled = fill(condition.value ?? null, known);
  if (!filled.ok && condition.exists === undefined) {
    return filled;
  }
  const against = wantedOf(condition, known);
  return against.ok
    ? {
        holds: compare(
          { ...condition, ...against.wanted },
          filled.ok ? filled.value : null
        ),
        ok: true,
      }
    : against;
};
