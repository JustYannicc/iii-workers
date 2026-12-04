// What a search asks of an event, and whether an event answers it. The store's index only narrows
// the events looked at; this file alone decides what matches, so every way of searching agrees.
import { stored } from "./facts.ts";
import type { Fact, Value } from "./facts.ts";

/** One thing a search asks: about one field (`field`, or any of `fields`), or about any field. */
export type Condition =
  | {
      readonly kind: "equals";
      readonly field?: string;
      readonly fields?: RegExp;
      readonly value: Value;
    }
  | {
      readonly kind: "contains";
      readonly field?: string;
      readonly text: string;
    }
  | {
      readonly kind: "range";
      readonly field: string;
      readonly min?: number;
      readonly max?: number;
    }
  | {
      readonly kind: "exists";
      readonly field: string;
      readonly exists: boolean;
    };

/** A number written as text, exactly as JavaScript writes it: `"1042"` yes, `"01042"` no. */
export const asNumber = (text: string): number | undefined => {
  const value = Number(text);
  return text !== "" && Number.isFinite(value) && String(value) === text
    ? value
    : undefined;
};

/**
 * The stored values equal to `value`: `1042` is found whether the event holds the number or the
 * text, and a long text by its stored beginning.
 */
export const equalTo = (value: Value): readonly Value[] => {
  const text = String(stored(String(value)));
  const number = asNumber(text);
  return number === undefined ? [text] : [text, number];
};

const sameValue = (held: Value, wanted: Value): boolean =>
  String(held) === String(stored(wanted));

// A range is over numbers: a value stored as text is not in any range.
const inRange = (held: Value, min?: number, max?: number): boolean =>
  typeof held === "number" &&
  (min === undefined || held >= min) &&
  (max === undefined || held <= max);

/**
 * Text without its case, for `contains`. The Greek sigma has two lower-case letters, and which
 * one a capital becomes depends on what follows it: both are one letter here.
 */
const folded = (text: string) =>
  text.toLowerCase().replaceAll("\u03C2", "\u03C3");

const under = (field: string, parent: string) =>
  field === parent || field.startsWith(`${parent}.`);

/** Whether the event with these facts answers the condition. */
export const holds = (
  condition: Condition,
  facts: readonly Fact[]
): boolean => {
  switch (condition.kind) {
    case "equals": {
      return facts.some(
        ({ field, value }) =>
          (condition.field === undefined || field === condition.field) &&
          (condition.fields === undefined || condition.fields.test(field)) &&
          sameValue(value, condition.value)
      );
    }
    case "contains": {
      const text = folded(condition.text.toWellFormed());
      return facts.some(
        ({ field, value }) =>
          (condition.field === undefined || field === condition.field) &&
          folded(String(value)).includes(text)
      );
    }
    case "range": {
      return facts.some(
        ({ field, value }) =>
          field === condition.field &&
          inRange(value, condition.min, condition.max)
      );
    }
    case "exists": {
      return (
        facts.some(({ field }) => under(field, condition.field)) ===
        condition.exists
      );
    }
    default: {
      return false;
    }
  }
};

/** Whether the event answers every condition. */
export const holdsAll = (
  conditions: readonly Condition[],
  facts: readonly Fact[]
): boolean => conditions.every((condition) => holds(condition, facts));
