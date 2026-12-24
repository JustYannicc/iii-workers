// Why a call that says too little is refused before the person is asked: it would do nothing, or
// Jira would choose for it.
import { textAt, valueAt } from "atlassian";
import type { Given, Show } from "atlassian";
import { Predicate } from "effect";

/** Whether a call says anything at `path`; an empty object, list or text says nothing. */
const says = (given: Given, path: string) => {
  const value = valueAt(given, ...path.split("."));
  return Predicate.isObject(value) || Array.isArray(value)
    ? Object.keys(value).length > 0
    : value !== undefined;
};

/** Refuses a call that leaves `path` out, or empty. */
export const lacks =
  (path: string, why: string) =>
  (given: Given): string | undefined =>
    says(given, path) && valueAt(given, ...path.split(".")) !== ""
      ? undefined
      : `${path} ${why}`;

/** Refuses a change that names none of the fields of `shows`. */
export const changesNothing =
  (shows: Readonly<Record<string, Show>>) =>
  (given: Given): string | undefined =>
    Object.keys(shows).some((path) => says(given, path))
      ? undefined
      : "it names nothing to change";

/** What an address looks like: something, an @, something, and no space. */
export const EMAIL = /^[^@\s]+@[^@\s]+$/u;

const NUMBER = /^\d{1,9}$/u;
/**
 * Refuses a call whose names under `keys` are no numbers: the line has them without quotes, and
 * words there would read as the line's own.
 */
export const notNumbers =
  (...keys: readonly string[]) =>
  (given: Given): string | undefined => {
    const wrong = keys.find(
      (key) => !NUMBER.test(textAt(given, "names", key) ?? "")
    );
    return wrong === undefined
      ? undefined
      : `names.${wrong} has to be a number`;
  };
