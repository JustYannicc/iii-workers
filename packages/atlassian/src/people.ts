// Whom a call names. Atlassian takes people by account id, in fields, in mentions of a formatted
// text (whose shown name is the caller's word) and in mentions of a plain one. An id says nothing
// to the person asked, so each is looked up, and a call carries their names beside it.
import { Predicate } from "effect";
import type { Schema } from "effect";

import { textsAt, valueAt } from "./given.ts";
import type { Given } from "./given.ts";

/** In a name's `of`: wherever an account id stands in the call. */
export const PEOPLE = "accountId";

const MENTION = /\[~accountid:(?<id>[^\]\s]+)\]/gu;

const isRecord = (value: Schema.Json): value is Schema.JsonObject =>
  Predicate.isObject(value);

/** Every account id in `value`, at any depth, in the order it stands there. */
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
  const { accountId, attrs, type, ...rest } = value;
  const mentioned =
    type === "mention" && attrs !== undefined && isRecord(attrs)
      ? attrs.id
      : undefined;
  return [
    ...[accountId, mentioned].filter((id) => Predicate.isString(id)),
    ...(mentioned === undefined && attrs !== undefined
      ? peopleWithin(attrs)
      : []),
    ...Object.values(rest).flatMap(peopleWithin),
  ];
};

/**
 * Everyone a call names, each once, by account id: those in the fields of `paths`, whatever they
 * are called, then everyone else in the order they stand in the call, then those `mentions` finds
 * in it: in a text whose format only the worker reads, such as Confluence's storage format.
 */
export const peopleIn = (
  given: Given,
  paths: readonly string[],
  mentions: (call: Given) => readonly string[] = () => []
): readonly string[] => {
  const { names: _names, account: _account, site: _site, ...call } = given;
  const named = paths.flatMap((path) => {
    const steps = path.split(".");
    const one = valueAt(call, ...steps);
    return Predicate.isString(one) ? [one] : textsAt(call, ...steps);
  });
  return [
    ...new Set([...named, ...peopleWithin(call), ...mentions(call)]),
  ].filter((id) => id !== "");
};
