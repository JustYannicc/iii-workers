// When a search finds nothing, why that may be: a field no event has (with the fields that look
// like it), a value that differs only in case, a time window outside what is stored. A wrong guess
// then comes back with what to try, not with an empty answer that looks like "nothing happened".
import type { DatabaseSync } from "node:sqlite";

import { spanOf } from "./db.ts";
import type { Condition } from "./match.ts";
import { fieldsOf } from "./plan.ts";
import type { Fields } from "./plan.ts";
import { iso } from "./when.ts";

const MAX_SUGGESTED = 5;

/** A field name as people misspell it: `order_id`, `orderId` and `order.id` are one. */
const loose = (name: string) =>
  name.toLowerCase().replaceAll(/[^a-z0-9]/gu, "");

const listed = (names: readonly string[]) =>
  names
    .slice(0, MAX_SUGGESTED)
    .map((name) => `\`${name}\``)
    .join(", ") + (names.length > MAX_SUGGESTED ? ", …" : "");

/** What to say about a field no stored event has. */
const unknownField = (field: string, known: readonly string[]): string => {
  const under = known.filter((path) => path.startsWith(`${field}.`));
  if (under.length > 0) {
    return `\`${field}\` is a group of fields, not a value: name one of ${listed(under)}, or leave \`field\` out to look at every field`;
  }
  if (loose(field) === "timestamp" || loose(field) === "time") {
    return `\`${field}\` is not searched as a field: an event's time is the window given with \`from\` and \`to\``;
  }
  const wanted = loose(field);
  const same = known.filter((path) => loose(path) === wanted);
  const close =
    same.length > 0
      ? same
      : known.filter((path) => {
          const candidate = loose(path);
          return (
            wanted.length >= 2 &&
            (candidate.startsWith(wanted) ||
              candidate.endsWith(wanted) ||
              wanted.endsWith(loose(path.split(".").at(-1) ?? path)))
          );
        });
  return close.length > 0
    ? `no stored event has a field \`${field}\`; did you mean ${listed(close)}?`
    : `no stored event has a field \`${field}\`; events::fields lists the fields that exist`;
};

/** What one condition's field or value may have got wrong, if anything. */
const conditionHint = (
  db: DatabaseSync,
  condition: Condition,
  fields: Fields
): string | undefined => {
  const field = "field" in condition ? condition.field : undefined;
  if (field === undefined) {
    return undefined;
  }
  const stored = fields.get(field);
  if (stored === undefined) {
    return unknownField(field, [...fields.keys()]);
  }
  if (condition.kind !== "equals" || stored.many) {
    return undefined;
  }
  // A field with few values: say so when one of them is the value in another case.
  const wanted = String(condition.value);
  const held = db
    .prepare("SELECT value FROM tops WHERE field = ?")
    .all(stored.id)
    .map((row) => String(row.value))
    .find(
      (value) =>
        value !== wanted && value.toLowerCase() === wanted.toLowerCase()
    );
  return held === undefined
    ? undefined
    : `\`${field}\` holds ${JSON.stringify(held)}, not ${JSON.stringify(wanted)}: \`equals\` is case-sensitive`;
};

/** What to say when the time window lies outside everything stored. */
const windowHint = (
  db: DatabaseSync,
  window: {
    readonly from?: number | undefined;
    readonly to?: number | undefined;
  }
): string | undefined => {
  const { newest, oldest } = spanOf(db);
  if (oldest === undefined || newest === undefined) {
    return undefined;
  }
  const before = window.to !== undefined && window.to <= oldest;
  const after = window.from !== undefined && window.from > newest;
  return before || after
    ? `the time window is outside what is stored: events from ${iso(oldest)} to ${iso(newest)}`
    : undefined;
};

/**
 * Hints for a search that found nothing, or none when the question gives no reason to doubt it.
 * `window` is the time asked for, in Unix milliseconds.
 */
export const hintsFor = (
  db: DatabaseSync,
  conditions: readonly Condition[],
  window: {
    readonly from?: number | undefined;
    readonly to?: number | undefined;
  }
): readonly string[] => {
  const fields = fieldsOf(db);
  const hints = conditions
    .map((condition) => conditionHint(db, condition, fields))
    .filter((hint) => hint !== undefined);
  // A value searched in every field, exactly: the commonest slip is its case.
  if (
    hints.length === 0 &&
    conditions.some(
      (condition) =>
        condition.kind === "equals" && condition.field === undefined
    )
  ) {
    hints.push(
      "`equals` matches a whole value exactly, case included; `contains` matches part of a value and ignores case"
    );
  }
  const outside = windowHint(db, window);
  return outside === undefined ? hints : [...hints, outside];
};
