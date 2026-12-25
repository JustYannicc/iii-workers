// Why a call is refused, and nothing changes: it says too little, two things at once, or
// something Confluence would read otherwise than the line does.
import { namesGiven, quoted, textAt, valueAt } from "atlassian";
import type { Given } from "atlassian";
import { Predicate } from "effect";

import { unclearName } from "./apart.ts";

/** How much of a name a refusal repeats: it is the caller's word. */
const MOST_OF_A_NAME = 60;

export type Check = (given: Given) => string | undefined;

/** Whether a call says anything at `path`; an empty object, list or text says nothing. */
export const says = (given: Given, path: string) => {
  const value = valueAt(given, ...path.split("."));
  return Predicate.isObject(value) || Array.isArray(value)
    ? Object.keys(value).length > 0
    : value !== undefined && value !== null && value !== "";
};

/** The first of several checks that finds something. */
export const firstOf =
  (...checks: readonly Check[]): Check =>
  (given) => {
    let found: string | undefined;
    for (const check of checks) {
      found ??= check(given);
    }
    return found;
  };

/** Refuses a call that leaves `path` out, or empty. */
export const lacks =
  (path: string, why: string): Check =>
  (given) =>
    says(given, path) ? undefined : `${path} ${why}`;

/** Refuses a call that leaves `path` out; one that empties it says so. */
export const hasField =
  (path: string, why: string): Check =>
  (call) =>
    valueAt(call, ...path.split(".")) === undefined
      ? `${path} ${why}`
      : undefined;

/** Refuses a change that names none of `paths`. */
export const changesNothing =
  (...paths: readonly string[]): Check =>
  (given) =>
    paths.some((path) => valueAt(given, ...path.split(".")) !== undefined)
      ? undefined
      : "it names nothing to change";

/** Refuses null, or a value of its own, where fields are expected: nobody would be shown it. */
export const holdsFields =
  (...paths: readonly string[]): Check =>
  (given) => {
    const wrong = paths.find((path) => {
      const value = valueAt(given, ...path.split("."));
      return value !== undefined && !Predicate.isObject(value);
    });
    return wrong === undefined ? undefined : `${wrong} has to hold its fields`;
  };

/** Refuses a second id that is not the first: Confluence takes one thing's id twice. */
export const sameId =
  (first: string, second: string): Check =>
  (given) =>
    textAt(given, ...first.split(".")) === textAt(given, ...second.split("."))
      ? undefined
      : `${second} has to be the same id as ${first}`;

/** Refuses a call that names none, or more than one, of `paths`. */
export const exactlyOne =
  (...paths: readonly string[]): Check =>
  (given) =>
    paths.filter((path) => says(given, path)).length === 1
      ? undefined
      : `it has to have exactly one of ${paths.join(", ")}`;

/** Refuses any value of `path` but these; one left out passes. */
export const only =
  (path: string, ...values: readonly (boolean | string)[]): Check =>
  (given) => {
    const value = valueAt(given, ...path.split("."));
    return value === undefined || values.some((each) => each === value)
      ? undefined
      : `${path} is taken as ${values.map(String).join(" or ")} only`;
  };

/** Refuses a call without the name `key`: `[]` says there is none, and leaving it out says nothing. */
export const saidName =
  (key: string, what: string): Check =>
  (given) =>
    valueAt(given, "names", key) === undefined
      ? `names.${key} has to say ${what}, [] for none`
      : undefined;

/** Refuses the name `key` where an entry could mean two people, one of `others` in the call among them. */
export const saidApart =
  (
    key: string,
    others: (given: Given) => readonly string[] = () => []
  ): Check =>
  (given) => {
    const name = unclearName(namesGiven(given, key), others(given));
    return name === undefined
      ? undefined
      : `names.${key}: ${quoted(name, MOST_OF_A_NAME)} alone does not say who is meant, so the whole account id has to stand behind it, as in Ada Example (id 712020:5b10) can edit`;
  };
