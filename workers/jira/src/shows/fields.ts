// How an issue's fields show in the line a person reads: each by its name and its value, a custom
// field by the name the call carries for it. What has no words refuses the call.
import { cut, listAt, quoted, richText, valueAt, whole } from "atlassian";
import type { Given, LineOf, Show } from "atlassian";
import { Predicate } from "effect";
import type { Schema } from "effect";
import type { Whole } from "person-approval/line";

import { after, eachOf, every, hasOnly, isList, isRecord } from "./parts.ts";

const CUSTOM = /^customfield_\d+$/u;
/** Two custom fields can have one name, by Atlassian's own words: the line has the id too. */
const CUSTOM_ID = "customfield_";
const FIELD = /^[A-Za-z][\w-]*$/u;
/** Whether `field` can be one of Jira's own: a custom field written in another way is none. */
const isOwn = (field: string) =>
  FIELD.test(field) && !field.toLowerCase().startsWith(CUSTOM_ID);
const isCustom = (field: string) => CUSTOM.test(field);

/** The custom fields in the records of `fields` at each of `paths`, in the order they stand. */
export const customFieldsAt =
  (...paths: readonly string[]) =>
  (given: Given): readonly string[] =>
    paths.flatMap((path) => {
      const at = valueAt(given, ...path.split("."));
      const records = isList(at)
        ? at.map((each) => valueAt(each, "fields"))
        : [at];
      return records.flatMap((record) =>
        isRecord(record) ? Object.keys(record).filter(isCustom) : []
      );
    });

/** How Jira names a thing in a field: by a word a person knows, never by an id alone. */
const WORDS = new Set(["name", "value", "key"]);

/** The one field of `value` and what it holds; undefined when it has none or more. */
const onlyFieldOf = (value: Schema.Json) => {
  const [first, ...more] = isRecord(value) ? Object.entries(value) : [];
  return more.length === 0 ? first : undefined;
};

/** The field that holds an issue's title. */
const TITLE = "summary";

/** One value of an issue's field. A text that is one of several, such as a label, is a name. */
const fieldValue = (
  value: Schema.Json,
  call: LineOf<string>,
  inQuotes?: Whole
): string | undefined => {
  if (value === null) {
    return "none";
  }
  if (Predicate.isString(value)) {
    return cut(value, call.most, inQuotes);
  }
  if (Predicate.isNumber(value) || Predicate.isBoolean(value)) {
    return String(value);
  }
  if (isList(value)) {
    return value.length === 0
      ? "none"
      : eachOf(value, (one) => fieldValue(one, call, whole))?.join(" + ");
  }
  if (isRecord(value) && value.type === "doc") {
    return richText("")(value, call)?.trim();
  }
  const [name, held] = onlyFieldOf(value) ?? [];
  if (name === undefined || !Predicate.isString(held)) {
    return undefined;
  }
  if (name === "accountId") {
    return call.holder(held);
  }
  return WORDS.has(name) ? whole(held) : undefined;
};

type NamesOf = (call: LineOf<string>) => readonly string[];

/**
 * Each field of `record` as `say` has it, custom ones by the call's names for them; `from` is how
 * many custom fields the call names ahead of these.
 */
const fieldsOf = (
  record: Schema.JsonObject,
  { most, names }: { readonly most: number; readonly names: readonly string[] },
  from: number,
  say: (held: Schema.Json, field: string) => string | undefined
) => {
  const custom = Object.keys(record).filter(isCustom);
  return every(
    Object.entries(record).map(([field, held]) => {
      if (isCustom(field)) {
        const name = names[from + custom.indexOf(field)];
        return name === undefined
          ? undefined
          : after(
              `${quoted(name, most)} (${field.replace(CUSTOM_ID, "id ")}) `,
              say(held, field)
            );
      }
      // Jira has no field with a space or a comma in its id: such words would read as the line's.
      return isOwn(field) ? after(`${field} `, say(held, field)) : undefined;
    })
  )?.join(", ");
};

/** The fields of an issue, each with its name and value; custom ones by the names in the call. */
export const issueFields =
  (names: NamesOf): Show =>
  (value, call) =>
    isRecord(value)
      ? fieldsOf(
          value,
          { most: call.most, names: names(call) },
          0,
          (held, field) =>
            fieldValue(held, call, field === TITLE ? whole : undefined)
        )
      : undefined;

const OPERATIONS = new Set(["add", "remove", "set"]);

/** One change of a field: `add "roof"`. */
const change = (value: Schema.Json, call: LineOf<string>) => {
  const [operation, held] = onlyFieldOf(value) ?? [];
  return operation !== undefined &&
    held !== undefined &&
    OPERATIONS.has(operation)
    ? after(
        `${operation} `,
        fieldValue(held, call, operation === "set" ? undefined : whole)
      )
    : undefined;
};

/** The changes `update` makes: a label added, a version taken away, each by its field. */
export const issueUpdates =
  (names: NamesOf, before: (given: Given) => number = () => 0): Show =>
  (value, call) =>
    isRecord(value)
      ? fieldsOf(
          value,
          { most: call.most, names: names(call) },
          before(call.given),
          (changes) => eachOf(changes, (one) => change(one, call))?.join(", ")
        )
      : undefined;

/** The issues a call makes at once, each with its fields. */
export const manyIssues: Show = (value, call) => {
  const before = (at: number) =>
    customFieldsAt("issues")({
      issues: isList(value) ? value.slice(0, at) : [],
    }).length;
  return eachOf(value, (issue, at) => {
    const { fields = null } = isRecord(issue) ? issue : {};
    return isRecord(issue) && hasOnly(issue, ["fields"]) && isRecord(fields)
      ? after(
          `${at + 1}. `,
          fieldsOf(
            fields,
            { most: call.most, names: call.names("fields") },
            before(at),
            (held, field) =>
              fieldValue(held, call, field === TITLE ? whole : undefined)
          )
        )
      : undefined;
  })?.join("; ");
};

export const customColumns = (given: Given) =>
  listAt(given, "body", "columns").flatMap((column) =>
    Predicate.isString(column) && isCustom(column) ? [column] : []
  );

/** The columns of a filter, custom ones by the names in the call. */
export const columns: Show = (value, { most, names }) => {
  const custom = customColumns({ body: { columns: value ?? null } });
  const said = eachOf(value, (column) => {
    if (!Predicate.isString(column)) {
      return;
    }
    const name = names("fields")[custom.indexOf(column)];
    if (isCustom(column)) {
      return name === undefined
        ? undefined
        : `${quoted(name, most)} (${column})`;
    }
    return whole(column);
  });
  return said?.length === 0 ? "none" : said?.join(", ");
};
