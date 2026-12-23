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
const idsIn = (value: Schema.Json): readonly string[] => {
  if (Predicate.isString(value)) {
    return Array.from(
      value.matchAll(MENTION),
      ({ groups }) => groups?.id ?? ""
    );
  }
  if (Array.isArray(value)) {
    return value.flatMap(idsIn);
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
    ...(mentioned === undefined && attrs !== undefined ? idsIn(attrs) : []),
    ...Object.values(rest).flatMap(idsIn),
  ];
};

/**
 * Everyone a call names, each once, by account id: those in the fields of `paths`, whatever they
 * are called, then everyone else in the order they stand in the call.
 */
export const peopleIn = (
  given: Given,
  paths: readonly string[]
): readonly string[] => {
  const { names: _names, account: _account, site: _site, ...call } = given;
  const named = paths.flatMap((path) => {
    const steps = path.split(".");
    const one = valueAt(call, ...steps);
    return Predicate.isString(one) ? [one] : textsAt(call, ...steps);
  });
  return [...new Set([...named, ...idsIn(call)])].filter((id) => id !== "");
};
