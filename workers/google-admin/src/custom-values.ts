// The Workspace's own fields on a user, when a call changes them. Google leaves a field a call does
// not name as it is, and takes a list of values as the whole list, each value with its type.
// https://developers.google.com/workspace/admin/directory/v1/guides/manage-schemas
import { Effect, Schema } from "effect";

import { onlyGoes, replaced } from "./there.ts";

type Json = typeof Schema.Json.Type;
type Values = Readonly<Record<string, Json>>;
const isValues = Schema.is(Schema.Record(Schema.String, Schema.Json));
const isList = Schema.is(Schema.Array(Schema.Json));

/** Values by schema name, then field name. */
type Custom = Readonly<Record<string, Values>>;

export const ValuesGone = Schema.Record(
  Schema.String,
  Schema.Record(
    Schema.String,
    Schema.Array(Schema.Json).check(Schema.isMinLength(1))
  )
).annotate({
  description:
    "For a custom field with several values, which customSchemas gives as the whole list: exactly the values it has now that the list leaves out, by schema name then field name, each as its value alone. Left out when nothing goes. The person reads it when approving, and nothing changes when anything else would go.",
});

/** What a schema's fields are now; empty when the user has none of them. */
const fieldsNow = (raw: Values, schema: string): Values => {
  const all = raw.customSchemas ?? null;
  const fields = isValues(all) ? (all[schema] ?? null) : null;
  return isValues(fields) ? fields : {};
};

/** The values of the custom fields a call changes, as Google had them. */
export const valuesOf = (raw: Values, changes: Custom) =>
  Object.fromEntries(
    Object.entries(changes).map(([schema, fields]) => [
      schema,
      replaced(fieldsNow(raw, schema), Object.keys(fields)),
    ])
  );

/** One of several values of a field, which Google keeps beside its type, as text to compare. */
const textOf = (item: Json) =>
  JSON.stringify(isValues(item) ? (item.value ?? null) : item);

/** The rest of what a value has, under what the call gives for it. */
const over = (now: Values, given: Values): Json => ({ ...now, ...given });

/** The values given, each that is there already with the type it has unless the call gives one. */
const typedAs = (now: readonly Json[], given: readonly Json[]) =>
  given.map((item) => {
    const same = now.find((each) => textOf(each) === textOf(item)) ?? null;
    return isValues(item) && isValues(same) && item.type === undefined
      ? over(same, item)
      : item;
  });

/** Every list of values a call replaces, with the one that takes its place. */
const listsOf = (raw: Values, changes: Custom) =>
  Object.entries(changes).flatMap(([schema, fields]) => {
    const now = fieldsNow(raw, schema);
    return Object.entries(fields).flatMap(([field, given]) => {
      const list = now[field] ?? null;
      return given !== null && isList(list)
        ? [{ field, given: isList(given) ? given : [given], list, schema }]
        : [];
    });
  });

const keyOf = (schema: string, field: string, text: string) =>
  JSON.stringify([schema, field, text]);

/**
 * The custom fields as they are sent: a value that stays keeps its type. Fails with
 * NotWhatWasApproved when a value would go that the call does not name.
 */
export const keptValues = Effect.fnUntraced(function* keptValues(
  raw: Values,
  changes: Custom,
  gone: typeof ValuesGone.Type = {}
) {
  const lists = listsOf(raw, changes);
  yield* onlyGoes("list of values", {
    given: lists.flatMap(({ field, given, schema }) =>
      given.map((item) => keyOf(schema, field, textOf(item)))
    ),
    gone: Object.entries(gone).flatMap(([schema, fields]) =>
      Object.entries(fields).flatMap(([field, values]) =>
        values.map((value) => keyOf(schema, field, JSON.stringify(value)))
      )
    ),
    now: lists.flatMap(({ field, list, schema }) =>
      list.map((item) => keyOf(schema, field, textOf(item)))
    ),
  });
  return Object.fromEntries(
    Object.entries(changes).map(([schema, fields]) => {
      const now = fieldsNow(raw, schema);
      return [
        schema,
        Object.fromEntries(
          Object.entries(fields).map(([field, given]) => {
            const list = now[field] ?? null;
            return [
              field,
              isList(given) && isList(list) ? typedAs(list, given) : given,
            ];
          })
        ),
      ];
    })
  );
});
