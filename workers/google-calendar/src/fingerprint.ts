// Which version of an event somebody read, told from what is in it. Google's own etag is another one
// after every guest's answer, and an approved change of a large event would never come through. So
// the worker makes its own from the whole answer, without what moves by itself: a field Google adds
// one day, which nobody here knows, counts too.
import { createHash } from "node:crypto";

import { Schema } from "effect";

type Json = typeof Schema.Json.Type;
type Fields = Readonly<Record<string, Json>>;

const isList = Schema.is(Schema.Array(Schema.Json));
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));

/**
 * What changes without anybody changing the event: Google's counters, and the reminders, which are
 * each account's own and no change of the event
 * (https://developers.google.com/workspace/calendar/api/v3/reference/events#reminders).
 */
const BY_ITSELF: ReadonlySet<string> = new Set([
  "etag",
  "reminders",
  "sequence",
  "updated",
]);
/** What a guest says to the invitation. */
const ANSWER: ReadonlySet<string> = new Set(["comment", "responseStatus"]);
/** Google signs the conference's data on its side; the data itself counts. */
const SIGNED: ReadonlySet<string> = new Set(["signature"]);

const without = (fields: Fields, left: ReadonlySet<string>): Fields =>
  Object.fromEntries(Object.entries(fields).filter(([key]) => !left.has(key)));

/** The value as text, the same whatever order its fields come in. */
const textOf = (value: Json): string => {
  if (isList(value)) {
    return `[${value.map(textOf).join(",")}]`;
  }
  if (!isObject(value)) {
    return JSON.stringify(value);
  }
  const fields = Object.entries(value)
    .map(([key, each]) => `${JSON.stringify(key)}:${textOf(each)}`)
    .toSorted();
  return `{${fields.join(",")}}`;
};

/** Who is invited, in no order, each without their answer. */
const invited = (attendees: Json): Json =>
  isList(attendees)
    ? attendees
        .map((each) => textOf(isObject(each) ? without(each, ANSWER) : each))
        .toSorted()
    : attendees;

/** How much of the hash a call carries: more than enough to tell one event from another. */
const LENGTH = 32;

/** What counts of one field of an event. */
const countedOf = (key: string, value: Json): Json => {
  if (key === "attendees") {
    return invited(value);
  }
  return key === "conferenceData" && isObject(value)
    ? without(value, SIGNED)
    : value;
};

/** The version of an event as Google answers it. */
export const fingerprintOf = (event: Fields) => {
  const counted = Object.entries(without(event, BY_ITSELF)).map(
    ([key, value]) => [key, countedOf(key, value)] as const
  );
  return createHash("sha256")
    .update(textOf(Object.fromEntries(counted)))
    .digest("hex")
    .slice(0, LENGTH);
};
