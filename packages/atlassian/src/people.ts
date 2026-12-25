// Whom a call names. Atlassian takes people by account id, in fields, in mentions of a formatted
// text (whose shown name is the caller's word) and in mentions of a plain one. An id says nothing
// to the person asked, so each is looked up, and a call carries their names beside it.
import { Predicate } from "effect";
import type { Schema } from "effect";

import { textAt, textsAt } from "./given.ts";
import type { Given } from "./given.ts";

/** In a name's `of`: wherever an account id stands in the call. */
export const PEOPLE = "accountId";

const MENTION = /\[~accountid:(?<id>[^\]\s]+)\]/gu;

const isRecord = (value: Schema.Json): value is Schema.JsonObject =>
  Predicate.isObject(value);

/**
 * Every account id in `value`, at any depth, in the order it stands there. One written as a number
 * counts as its text, which is how a line reads it too.
 */
export const peopleWithin = (value: Schema.Json): readonly string[] => {
  if (Predicate.isString(value)) {
    return Array.from(
      value.matchAll(MENTION),
      ({ groups }) => groups?.id ?? ""
    );
  }
  if (Array.isArray(value)) {
    return value.flatMap(peopleWithin);
  }
  if (!isRecord(value)) {
    return [];
  }
  const { attrs, type, ...rest } = value;
  return [
    ...[
      textAt(value, "accountId"),
      type === "mention" ? textAt(attrs, "id") : undefined,
    ].filter((id) => id !== undefined),
    ...(attrs === undefined ? [] : peopleWithin(attrs)),
    ...Object.values(rest).flatMap(peopleWithin),
  ];
};

/**
 * Everyone a call names, each once, by account id: those in the fields of `paths`, whatever they
 * are called, then everyone else in the order they stand in the call, then those `mentions` finds
 * in it: in a text whose format only the worker reads, such as Confluence's storage format.
 * Undefined when `mentions` cannot tell, which is not the same as nobody.
 */
export const peopleIn = (
  given: Given,
  paths: readonly string[],
  mentions: (call: Given) => readonly string[] | undefined = () => []
): readonly string[] | undefined => {
  const { names: _names, account: _account, site: _site, ...call } = given;
  const named = paths.flatMap((path) => {
    const steps = path.split(".");
    const one = textAt(call, ...steps);
    return one === undefined ? textsAt(call, ...steps) : [one];
  });
  const mentioned = mentions(call);
  return mentioned === undefined
    ? undefined
    : [...new Set([...named, ...peopleWithin(call), ...mentioned])].filter(
        (id) => id !== ""
      );
};
