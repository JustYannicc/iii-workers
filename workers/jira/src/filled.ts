// What a call leaves out goes back as it is where Jira takes everything there is: who may see a
// comment or a logged time, the rest of a web link, of a sprint, of a dashboard. `now` is what
// `before` read once the person approved. Undefined when it does not tell, and nothing is changed.
import { valueAt } from "atlassian";
import type { Given } from "atlassian";
import { Predicate } from "effect";
import type { Schema } from "effect";

import { isRecord } from "./shows/parts.ts";

type Value = Schema.Json | undefined;

const entriesOf = (value: Value) =>
  isRecord(value) ? Object.entries(value) : [];
/** The fields of `now` that hold something, with those of `given` in their place. */
const over = (now: Value, given: Value): Schema.JsonObject =>
  Object.fromEntries([
    ...entriesOf(now).filter(([, value]) => value !== null),
    ...entriesOf(given),
  ]);
/** The call with `more` in its body, where the body does not say otherwise. */
const filledWith = (given: Given, more: Value): Given =>
  over(given, { body: over(more, valueAt(given, "body")) });
const isNamed = (value: Value) => Predicate.isString(valueAt(value, "name"));
/** One field of `now`, to put back; null when it holds nothing. */
const only = (now: Value, field: string): Schema.JsonObject => ({
  [field]: valueAt(now, field) ?? null,
});

/** The mark of an internal note, as Jira Service Management keeps it: customers do not read one. */
const INTERNAL = [{ key: "sd.public.comment", value: { internal: true } }];

/** A comment's text changes; who sees it stays, unless the call says otherwise. */
export const sameComment = (given: Given, now: Schema.Json) => {
  const isPublic = valueAt(now, "jsdPublic") ?? true;
  if (!Predicate.isBoolean(isPublic) || valueAt(now, "body") === undefined) {
    return;
  }
  return filledWith(
    given,
    over(only(now, "visibility"), isPublic ? null : { properties: INTERNAL })
  );
};
/** The same of a logged time. */
export const sameWork = (given: Given, now: Schema.Json) =>
  valueAt(now, "timeSpent") === undefined
    ? undefined
    : filledWith(given, only(now, "visibility"));

/** A web link keeps its picture, status and application, which no call takes, and what one leaves out. */
export const sameLink = (given: Given, now: Schema.Json) => {
  const object = valueAt(now, "object");
  if (!isRecord(object)) {
    return;
  }
  const body = over(now, valueAt(given, "body"));
  return over(given, {
    body: over(body, {
      object: over(object, valueAt(given, "body", "object")),
    }),
  });
};
/** The same for one that is made when there is none yet: `now` is null then. */
export const sameLinkOrNew = (given: Given, now: Schema.Json) =>
  now === null ? given : sameLink(given, now);

/** Jira leaves out a sprint's goal and dates when there are none, but always says its state. */
export const sameSprint = (given: Given, now: Schema.Json) =>
  isNamed(now) && Predicate.isString(valueAt(now, "state"))
    ? filledWith(given, now)
    : undefined;

/** A dashboard's shares are in every call; its description may be left out. */
export const sameDashboard = (given: Given, now: Schema.Json) =>
  isNamed(now) ? filledWith(given, only(now, "description")) : undefined;
