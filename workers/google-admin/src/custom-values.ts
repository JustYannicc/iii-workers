// The Workspace's own fields on a user, when a call changes them. Google leaves a field a call does
// not name as it is, empties one that is null, and takes a list of values as the whole list, each
// value with its type.
// https://developers.google.com/workspace/admin/directory/v1/guides/manage-schemas
import { Effect, Option, Schema } from "effect";

import { heldTo, newIn, orOnlyNew } from "./asks.ts";
import { isAllSaid, without } from "./lists.ts";
import { replaced } from "./there.ts";

type Json = typeof Schema.Json.Type;
type Values = Readonly<Record<string, Json>>;
const isValues = Schema.is(Schema.Record(Schema.String, Schema.Json));
const isList = Schema.is(Schema.Array(Schema.Json));

/** Values by schema name, then field name. */
type Custom = Readonly<Record<string, Values>>;
/** Some of a field's values, by schema name, then field name. */
type Some = Readonly<Record<string, Readonly<Record<string, readonly Json[]>>>>;

/** One of the several values of a field, with every part Google has for it. */
const One = Schema.Struct({
  customType: Schema.optionalKey(Schema.String),
  type: Schema.optionalKey(
    Schema.Literals(["custom", "home", "other", "work"])
  ),
  value: Schema.Json,
});
const asOne = Schema.decodeUnknownOption(One, { onExcessProperty: "error" });

/** One of several values by its parts; none for what is no such value, or has another part. */
export const partsOf = (item: Json) => Option.getOrUndefined(asOne(item));

/** Whether Google takes this as one of several values: a type of one's own has its name. */
const isOneOfSeveral = (item: Json) => {
  const one = partsOf(item);
  return (
    one !== undefined &&
    (one.type === "custom") === (one.customType !== undefined)
  );
};

export const CustomValues = Schema.Record(
  Schema.String,
  Schema.Record(Schema.String, Schema.Json)
)
  .check(
    Schema.makeFilter((custom) =>
      Object.keys(custom).length > 0 &&
      Object.values(custom).every((fields) => Object.keys(fields).length > 0)
        ? true
        : "give at least one thing to change: a schema in customSchemas names a field"
    ),
    Schema.makeFilter((custom) =>
      Object.values(custom)
        .flatMap((fields) => Object.values(fields))
        .every(
          (given) => !isList(given) || given.every((one) => isOneOfSeveral(one))
        )
        ? true
        : 'each of several values of a custom field is an object: its value, and a type of work, home or other, or of custom with its customType, such as {"value": "x", "type": "work"}'
    )
  )
  .annotate({
    description:
      "Values of custom schema fields, by schema name then field name. A field with several values takes a list of objects, each with its value and, if it has one, its type (work, home, other, or custom with customType); null empties a field.",
  });

const SomeValues = Schema.Record(
  Schema.String,
  Schema.Record(Schema.String, Schema.Array(Schema.Json))
);
export const ValuesGone = SomeValues.annotate({
  description:
    "For each custom field that customSchemas gives as a list or as null, and for no other, by schema name then field name: exactly what goes, [] when nothing does. Each value is given exactly as google-admin::users::get with with_custom_fields answers it, its type too: of a list the whole object, else the value itself. One whose type changes goes with the type it has now. The person reads it when approving, and nothing changes when anything else would go.",
});
export const ValuesNew = SomeValues.annotate({
  description: `By schema name then field name. ${newIn("list of values in customSchemas")}`,
});

/** What a schema's fields are now; empty when the user has none of them. */
const fieldsNow = (raw: Values, schema: string): Values => {
  const all = raw.customSchemas ?? null;
  const fields = isValues(all) ? (all[schema] ?? null) : null;
  return isValues(fields) ? fields : {};
};

/** All custom fields of a user, by schema name then field name. */
export const customOf = (raw: Values) =>
  Object.fromEntries(
    Object.keys(isValues(raw.customSchemas) ? raw.customSchemas : {}).map(
      (schema) => [schema, fieldsNow(raw, schema)]
    )
  );

/** The values of the custom fields a call changes, as Google had them. */
export const valuesOf = (raw: Values, changes: Custom) =>
  Object.fromEntries(
    Object.entries(changes).map(([schema, fields]) => [
      schema,
      replaced(fieldsNow(raw, schema), Object.keys(fields)),
    ])
  );

/** A value and its type as text, to compare. */
const textOf = (item: Json) =>
  JSON.stringify(
    isValues(item)
      ? Object.entries(item).toSorted(([one], [other]) =>
          one < other ? -1 : 1
        )
      : [item]
  );
const textsOf = (items: readonly Json[] | undefined) => items?.map(textOf);

/** Every field a call changes, with what it says of it. */
const fieldsOf = (changes: Custom, gone: Some = {}, added: Some = {}) =>
  Object.entries(changes).flatMap(([schema, fields]) =>
    Object.entries(fields).map(([field, given]) => ({
      added: added[schema]?.[field],
      field,
      given,
      gone: gone[schema]?.[field],
      schema,
    }))
  );

const countOf = (some: Some = {}) =>
  Object.values(some).flatMap((fields) => Object.keys(fields)).length;

/**
 * Refuses a list, or a field that is emptied, without what goes, and what goes or is new for a
 * field that is not given so.
 */
export const saysWhichValuesGo = Schema.makeFilter(
  ({
    changes: { customSchemas = {} },
    values_gone,
    values_new,
  }: {
    readonly changes: { readonly customSchemas?: Custom };
    readonly values_gone?: Some | undefined;
    readonly values_new?: Some | undefined;
  }) => {
    const all = fieldsOf(customSchemas, values_gone, values_new);
    const whole = all.filter(({ given }) => given === null || isList(given));
    if (
      whole.some(({ gone }) => gone === undefined) ||
      whole.length !== countOf(values_gone)
    ) {
      return "values_gone names what goes for each custom field given as a list or as null, [] when nothing does, and for no other: google-admin::users::get with with_custom_fields reads what is there";
    }
    const fresh = all.filter(({ added }) => added !== undefined);
    return fresh.length === countOf(values_new) &&
      fresh.every(
        ({ added, given }) =>
          isList(given) &&
          without(textsOf(added) ?? [], given.map(textOf)).length === 0
      )
      ? true
      : "values_new names only values that the same field's list in customSchemas gives, exactly as it gives them";
  }
);

/** What to do where a list of values is too long to be read whole; nothing where there is none. */
export const orOnlyNewValues = ({
  changes: { customSchemas = {} },
}: {
  readonly changes: { readonly customSchemas?: Custom };
}) =>
  fieldsOf(customSchemas).some(({ given }) => isList(given))
    ? orOnlyNew("values_new")()
    : "";

const hasType = (item: Json) => isValues(item) && item.type !== undefined;
const valueOf = (item: Json) =>
  JSON.stringify(isValues(item) ? (item.value ?? null) : item);

/** The values given, each that is there already with the type it has unless the call gives one. */
const typedAs = (now: readonly Json[], given: readonly Json[]) => {
  const left = [...now];
  const take = (isIt: (each: Json) => boolean) => {
    const at = left.findIndex(isIt);
    return at === -1 ? undefined : left.splice(at, 1)[0];
  };
  // Those given with their type first: each of them is surely the one it names.
  for (const item of given) {
    if (hasType(item)) {
      take((each) => textOf(each) === textOf(item));
    }
  }
  return given.map((item) =>
    hasType(item)
      ? item
      : (take((each) => isValues(each) && valueOf(each) === valueOf(item)) ??
        item)
  );
};

/** What a field has now, as a list: one value is a list of it. */
const listOf = (now: Json): readonly Json[] => {
  if (isList(now)) {
    return now;
  }
  return now === null ? [] : [now];
};

/**
 * The custom fields as they are sent: a value that stays keeps its type. Fails with
 * NotWhatWasApproved when a value would go that the call does not name.
 */
export const keptValues = Effect.fnUntraced(function* keptValues(
  raw: Values,
  changes: Custom,
  gone: Some | undefined,
  added: Some | undefined
) {
  const sent: Record<string, Record<string, Json>> = {};
  for (const each of fieldsOf(changes, gone, added)) {
    const { field, given, schema } = each;
    const now = fieldsNow(raw, schema)[field] ?? null;
    const values = isList(given) ? typedAs(listOf(now), given) : given;
    const isWhole = values === null || isList(values);
    // One value in place of several would take them all, and nothing in the call says so.
    yield* heldTo("field with several values", isWhole || !isList(now));
    yield* heldTo(
      "list of values",
      !isWhole ||
        isAllSaid({
          added: textsOf(each.added),
          given: listOf(values).map(textOf),
          gone: textsOf(each.gone),
          now: listOf(now).map(textOf),
        })
    );
    sent[schema] = { ...sent[schema], [field]: values };
  }
  return sent;
});
