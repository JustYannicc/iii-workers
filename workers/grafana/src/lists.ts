// A field that holds a list takes the place of all that was there: what the person reads of it, what falls
// out of it, and whether Grafana still has the list they read. Pure.
import { Option, Schema } from "effect";

import { intervalIn } from "./intervals.ts";
import { whole, wholeJson } from "./words.ts";

type Json = typeof Schema.Json.Type;

const isText = Schema.is(Schema.NonEmptyString);
const isList = Schema.is(Schema.Array(Schema.Json));
const isFields = Schema.is(Schema.Record(Schema.String, Schema.Json));

/** JSON with the keys of every object in one order, so that what is the same reads the same. */
const inOrder = (value: Json): string => {
  if (Array.isArray(value)) {
    return `[${value.map(inOrder).join(",")}]`;
  }
  const fields = isFields(value) ? Object.entries(value) : undefined;
  return fields === undefined
    ? JSON.stringify(value)
    : `{${fields
        .toSorted(([one], [other]) => (one < other ? -1 : 1))
        .map(([key, held]) => `${JSON.stringify(key)}:${inOrder(held)}`)
        .join(",")}}`;
};
/** What two items that mean the same have in common. */
const keyOf = (item: Json) => intervalIn(item) ?? inOrder(item);
const keysOf = (list: Json) => (Array.isArray(list) ? list.map(keyOf) : []);

/** An item as the person reads it: a text in quotes, an interval in words, anything else as JSON. */
const itemShown = (item: Json) =>
  isText(item) ? whole(item) : (intervalIn(item) ?? wholeJson(item));

/** How a list says one of its items. */
export type ShowsItem = (item: Json) => string;

/** Every item, or `none`. */
export const listShown = (list: Json, item: ShowsItem = itemShown) =>
  isList(list) && list.length > 0
    ? list.map((each) => item(each)).join(", ")
    : "none";

const readJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.Json))
);

/**
 * The items of a list as `now` gives it: JSON, or addresses as Grafana keeps them, in one text. Undefined
 * for a text that is neither.
 */
export const itemsIn = (said: string): readonly Json[] | undefined => {
  const list = Option.getOrUndefined(readJson(said));
  if (list !== undefined) {
    return list;
  }
  const parts = said
    .split(/[;,\n]/u)
    .map((part) => part.trim())
    .filter((part) => part !== "");
  return parts.length > 0 && parts.every((part) => part.includes("@"))
    ? parts
    : undefined;
};

/**
 * A list that takes the place of the one `now` gives, and what falls out of that. In brief, those that are
 * in both are counted.
 */
export const replacing = (
  said: string,
  then: Json,
  isBrief: boolean,
  says: ShowsItem = itemShown
) => {
  const had = itemsIn(said) ?? [];
  const before = new Set(had.map(keyOf));
  const after = new Set(keysOf(then));
  const gone = had.filter((item) => !after.has(keyOf(item)));
  const added = (isList(then) ? then : []).filter(
    (item) => !before.has(keyOf(item))
  );
  const kept = after.size - new Set(added.map(keyOf)).size;
  const list =
    isBrief && kept > 0
      ? [
          ...added.map((each) => says(each)),
          `${kept} ${kept === 1 ? "stays" : "stay"}`,
        ].join(", ")
      : listShown(then, says);
  return gone.length === 0
    ? list
    : `${list}, NO LONGER ${gone.map((each) => says(each)).join(", ")}`;
};

/** Whether `now` says a list as Grafana has it, which writes an empty one as null too. */
export const isListed = (said: string, there: Json) => {
  const held = isText(there) ? itemsIn(there) : (there ?? []);
  const given = itemsIn(said);
  return (
    given !== undefined &&
    Array.isArray(held) &&
    inOrder(given.map(keyOf)) === inOrder(held.map(keyOf))
  );
};
