// Which version of an event somebody read, told from what is in it. Google's own etag is another one
// after every guest's answer, and an approved change of a large event would never come through. So
// the worker makes its own from the whole answer, without what moves by itself: a field Google adds
// one day, which nobody here knows, counts too.
import { createHash } from "node:crypto";

import { Option, Schema } from "effect";

type Json = typeof Schema.Json.Type;
type Fields = Readonly<Record<string, Json>>;

const isList = Schema.is(Schema.Array(Schema.Json));
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));

/**
 * What changes without anybody changing the event: Google's counters, the reminders, which are each
 * account's own, and the address of its page, which says nothing of the event
 * (https://developers.google.com/workspace/calendar/api/v3/reference/events#reminders).
 */
const BY_ITSELF: ReadonlySet<string> = new Set([
  "etag",
  "htmlLink",
  "reminders",
  "sequence",
  "updated",
]);
/** What a guest says to the invitation, how many they bring along included. */
const ANSWER: ReadonlySet<string> = new Set([
  "additionalGuests",
  "comment",
  "responseStatus",
]);
/** Google signs the conference's data on its side; the data itself counts. */
const SIGNED: ReadonlySet<string> = new Set(["signature"]);
/** How far Google is with making a conference it was asked for. */
const PROGRESS: ReadonlySet<string> = new Set(["status"]);
/** The fields that hold a time. */
const TIMES: ReadonlySet<string> = new Set([
  "end",
  "originalStartTime",
  "start",
]);
/** A time that says where it stands: one without its offset is no moment. */
const momentIn = Schema.decodeUnknownOption(
  Schema.Struct({
    dateTime: Schema.String.check(Schema.isPattern(/(?:Z|[+-]\d{2}:\d{2})$/u)),
  })
);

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

/**
 * A time as the moment it is: Google writes it in whatever zone a list was asked for, and the event
 * is the same. The zone the event itself was written in stays beside it.
 */
const momentOf = (time: Fields): Fields => {
  const moment = momentIn(time);
  return Option.isSome(moment)
    ? { ...time, dateTime: Date.parse(moment.value.dateTime) }
    : time;
};

const conferenceOf = (conference: Fields): Fields => {
  const data = without(conference, SIGNED);
  const { createRequest = null } = data;
  return isObject(createRequest)
    ? { ...data, createRequest: without(createRequest, PROGRESS) }
    : data;
};

/** What counts of one field of an event. */
const countedOf = (key: string, value: Json): Json => {
  if (key === "attendees") {
    return invited(value);
  }
  if (!isObject(value)) {
    return value;
  }
  if (TIMES.has(key)) {
    return momentOf(value);
  }
  return key === "conferenceData" ? conferenceOf(value) : value;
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
