// Filling `{{path}}` in a step's texts from what the run knows, and judging a condition. Pure.
import * as Predicate from "effect/Predicate";
import type * as Schema from "effect/Schema";

import type { Condition } from "./definition.ts";

/** What a run knows by name: `event`, each finished step, and the items it is inside of. */
export type Known = ReadonlyMap<string, Schema.Json>;

export type Filled =
  | { readonly ok: true; readonly value: Schema.Json }
  | { readonly ok: false; readonly missing: string };

const PLACEHOLDER =
  /\{\{\s*(?<path>[^{}?|]+?)(?<optional>\??)\s*(?:\|\s*(?<as>date|time)\s*)?\}\}/gu;
const ONLY = new RegExp(`^${PLACEHOLDER.source}$`, "u");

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

/** A path a text names. */
export interface Named {
  readonly path: string;
  /** Written `{{path?}}`: it may be missing. */
  readonly optional: boolean;
}

/** Every path a value names. */
export const pathsIn = (value: Schema.Json): readonly Named[] => {
  if (Predicate.isString(value)) {
    return [...value.matchAll(PLACEHOLDER)].map(({ groups }) => ({
      optional: groups?.optional === "?",
      path: groups?.path ?? "",
    }));
  }
  if (isList(value)) {
    return value.flatMap(pathsIn);
  }
  return isObject(value) ? Object.values(value).flatMap(pathsIn) : [];
};

/** A value inside a text: a text as it is, anything else as JSON. */
export const asText = (value: Schema.Json): string =>
  Predicate.isString(value) ? value : JSON.stringify(value);

/** Whether a text is one `{{path}}` and nothing else, so that it becomes the value itself. */
export const isOnePath = (text: string): boolean => ONLY.test(text);

/** The date or the time of a timestamp, on the clock it is written in; anything else as it is. */
const partOf = (value: Schema.Json, as: string | undefined): Schema.Json => {
  const stamp = Predicate.isString(value)
    ? /^(?<date>\d{4}-\d{2}-\d{2})(?:T(?<time>\d{2}:\d{2}))?/u.exec(value)
    : null;
  return as === undefined ? value : (stamp?.groups?.[as] ?? value);
};

const fillText = (text: string, known: Known): Filled => {
  const only = ONLY.exec(text)?.groups;
  if (only !== undefined) {
    const path = only.path ?? "";
    const value = lookUp(known, path);
    if (value !== undefined) {
      return { ok: true, value: partOf(value, only.as) };
    }
    return only.optional === "?"
      ? { ok: true, value: null }
      : { missing: path, ok: false };
  }
  let missing: string | undefined;
  const value = text.replaceAll(
    PLACEHOLDER,
    (
      _whole,
      path: string,
      optional: string,
      as: string | undefined
    ): string => {
      const found = lookUp(known, path);
      if (found === undefined || found === null) {
        if (optional !== "?") {
          missing ??= path;
        }
        return "";
      }
      return asText(partOf(found, as));
    }
  );
  return missing === undefined ? { ok: true, value } : { missing, ok: false };
};

/** `value` with every `{{path}}` in it filled; what comes in from a run is never filled again. */
export const fill = (value: Schema.Json, known: Known): Filled => {
  if (Predicate.isString(value)) {
    return fillText(value, known);
  }
  if (isList(value)) {
    const items: Schema.Json[] = [];
    for (const item of value) {
      const filled = fill(item, known);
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
      const filled = fill(item, known);
      if (!filled.ok) {
        return filled;
      }
      entries.push([key, filled.value]);
    }
    return { ok: true, value: Object.fromEntries(entries) };
  }
  return { ok: true, value };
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
