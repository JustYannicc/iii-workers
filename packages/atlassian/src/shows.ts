// How a field of a call shows in the line the person reads. Each gives its field's value in words,
// or undefined when it cannot, and then the call is refused: what nobody was shown is never sent.
import { Predicate } from "effect";
import type { Schema } from "effect";
import type { Whole } from "person-approval/line";

import type { LineOf } from "./marks.ts";
import { shownText } from "./shown-adf.ts";
import { addressSaid, cut, whole } from "./words.ts";

export type Show = (
  value: Schema.Json,
  call: LineOf<string>
) => string | undefined;

const NOTHING = "none";

const textOf = (value: Schema.Json) =>
  Predicate.isString(value) || Predicate.isNumber(value)
    ? String(value)
    : undefined;

/** A text of the person's: cut where it is long, with how long it is. A name's `inQuotes` is `whole`. */
export const words =
  (label: string, inQuotes?: Whole): Show =>
  (value, { most }) => {
    const text = value === null ? undefined : textOf(value);
    if (value === null) {
      return `${label} ${NOTHING}`;
    }
    return text === undefined
      ? undefined
      : `${label} ${cut(text, most, inQuotes)}`;
  };

/** A formatted text, or a plain one that may mention people: the line names them at its end. */
export const richText =
  (label: string): Show =>
  (value, { called, most }) => {
    if (value === null) {
      return `${label} ${NOTHING}`;
    }
    const text = shownText(value, called);
    return text === undefined ? undefined : `${label} ${cut(text, most)}`;
  };

/** A name, an address, a date or a number: never cut. */
export const exact =
  (label: string): Show =>
  (value) => {
    if (value === null) {
      return `${label} ${NOTHING}`;
    }
    const text = textOf(value);
    return text === undefined ? undefined : `${label} ${whole(text)}`;
  };

/** A mail or web address: never cut, with what is odd about it in words behind it. */
export const address =
  (label: string): Show =>
  (value, { most }) => {
    if (value === null) {
      return `${label} ${NOTHING}`;
    }
    const text = textOf(value);
    return text === undefined
      ? undefined
      : `${label} ${addressSaid(text, most)}`;
  };

/** Several texts, each as `said` has it. */
const listOf =
  (label: string, said: (text: string, most: number) => string): Show =>
  (value, { most }) => {
    const each: readonly Schema.Json[] = Array.isArray(value) ? value : [value];
    const known = each.flatMap((item) => textOf(item) ?? []);
    const list = known.map((text) => said(text, most)).join(", ");
    return known.length === each.length
      ? `${label} ${list || NOTHING}`
      : undefined;
  };

/** Several names, each whole. */
export const exactList = (label: string) => listOf(label, whole);

/** Several mail or web addresses, each as `address` has it. */
export const addressList = (label: string) => listOf(label, addressSaid);

/** One of two things said in words. */
export const either =
  (yes: string, no: string): Show =>
  (value) => {
    const said = value === true ? yes : no;
    return Predicate.isBoolean(value) ? said : undefined;
  };

/** Somebody who is given something, by their name and the end of their id; nobody for null. */
export const someone =
  (label: string): Show =>
  (value, { holder }) => {
    if (value === null || value === "") {
      return `${label} nobody`;
    }
    return Predicate.isString(value) ? `${label} ${holder(value)}` : undefined;
  };

/** The name the call carries under `key` for the id in this field. */
export const calledAs =
  (label: string, key: string): Show =>
  (value, { name }) =>
    value === null ? `${label} ${NOTHING}` : `${label} ${whole(name(key))}`;
