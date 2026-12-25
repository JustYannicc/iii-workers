// What stands in a database: the names of its fields and of the options of one, and what a row holds
// now. A call names all of them by id only.
// https://developer.atlassian.com/cloud/confluence/databases-api-getting-started/
import { listAt, several, textAt, valueAt } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Predicate, Schema } from "effect";

import { service } from "../service.ts";
import { all, idAt, known, maybe, text } from "./reads.ts";
import type { Fails, Needs, Reads, Site } from "./reads.ts";

type Value = Schema.Json | undefined;
const isRecord = (value: Value): value is Schema.JsonObject =>
  Predicate.isObject(value);

/** One cell a call writes: in which row of the call, under which field, and what. */
export interface Cell {
  readonly field: string;
  readonly row: number;
  readonly value: Schema.Json;
}

export const rowsOf = (given: Given) => listAt(given, "body", "entries");
/** Every cell of a call, in its order. */
export const cellsOf = (given: Given): readonly Cell[] =>
  rowsOf(given).flatMap((entry, row) => {
    const values = valueAt(entry, "values");
    return isRecord(values)
      ? Object.entries(values).map(([field, value]) => ({ field, row, value }))
      : [];
  });

/** The fields a call writes to, each once. */
export const fieldsOf = (given: Given) => [
  ...new Set(cellsOf(given).map(({ field }) => field)),
];
/** The options a cell chooses, by id. */
export const optionsIn = (value: Value) =>
  textAt(value, "type") === "select"
    ? listAt(value, "value").map((option) => textAt(option, "id") ?? "")
    : [];
const optionsOf = (given: Given) =>
  cellsOf(given).flatMap(({ field, value }) =>
    optionsIn(value).map((option) => ({ field, option }))
  );

const Option = Schema.Struct({ id: text, label: text });
const Fields = Schema.Struct({
  results: maybe(
    Schema.Array(
      Schema.Struct({
        id: text,
        name: text,
        settings: maybe(
          Schema.Struct({ options: maybe(Schema.Array(Option)) })
        ),
      })
    )
  ),
});
const MOST = 250;

/** The fields Confluence lists; one that is not among the first stays unnamed, which refuses. */
const fieldsNow = (at: Site, given: Given) =>
  at
    .send({
      method: "GET",
      params: { id: idAt(given, "id") },
      path: `${at.v2}/databases/{id}/fields`,
      query: { limit: MOST },
    })
    .pipe(
      service.as(Fields),
      Effect.map(({ results }) => results ?? [])
    );

const Row = Schema.Struct({
  values: maybe(Schema.Record(Schema.String, Schema.Json)),
});
/** How many rows are asked for at once: a call can change a hundred. */
const AT_ONCE = 4;
/** What the rows a call changes hold now, in its order. */
export const rowsNow = (at: Site, given: Given) =>
  Effect.forEach(
    rowsOf(given),
    (entry) =>
      at
        .send({
          method: "GET",
          params: { entry: textAt(entry, "id") ?? "", id: idAt(given, "id") },
          path: `${at.v2}/databases/{id}/entries/{entry}`,
        })
        .pipe(
          service.as(Row),
          Effect.map(({ values }) => known(values))
        ),
    { concurrency: AT_ONCE }
  );

const FORMATTED = " (formatted)";
/** What a cell holds, as its words; "" for an empty one, undefined for what Confluence left out. */
const heldIn = (value: Value): string | undefined => {
  const type = textAt(value, "type");
  if (type === "text") {
    const rich = valueAt(value, "rich");
    const isFormatted = rich !== null && rich !== undefined;
    return `${textAt(value, "plain") ?? ""}${isFormatted ? FORMATTED : ""}`;
  }
  if (type === "select") {
    return all(
      listAt(value, "value").map((option) => textAt(option, "label"))
    )?.join(", ");
  }
  if (type === "checkbox") {
    return valueAt(value, "value") === true ? "yes" : "no";
  }
  return type === "date" || type === "number"
    ? (textAt(value, "value") ?? "")
    : undefined;
};

/** The names of the fields and options a call writes. */
export const written: Readonly<Record<"fields" | "options", Reads>> = {
  fields: several<Site, Fails, Needs>({
    count: (given) => fieldsOf(given).length,
    description: `The name of each field the call writes to, each once, in the order they first stand in it: name of confluence::api::get-database-fields. Atlassian takes rows only on sites it enrolled for that; any other answers 403. In a new row a field the call leaves out gets the default the database has for it; to leave it empty, write null.`,
    of: [],
    read: (given, at) =>
      fieldsNow(at, given).pipe(
        Effect.map((fields) =>
          all(
            fieldsOf(given).map((id) =>
              known(fields.find((field) => field.id === id)?.name)
            )
          )
        )
      ),
  }),
  options: several<Site, Fails, Needs>({
    count: (given) => optionsOf(given).length,
    description:
      "The label of each option the call chooses, in its order: settings.options of confluence::api::get-database-fields; left out when it chooses none.",
    of: [],
    read: (given, at) =>
      fieldsNow(at, given).pipe(
        Effect.map((fields) =>
          all(
            optionsOf(given).map(({ field, option }) =>
              known(
                fields
                  .find(({ id }) => id === field)
                  ?.settings?.options?.find(({ id }) => id === option)?.label
              )
            )
          )
        )
      ),
  }),
};

/** What an update replaces, and what each of its rows is called: what stands in its first field. */
export const replaced: Readonly<Record<"rows" | "was", Reads>> = {
  rows: several<Site, Fails, Needs>({
    count: (given) => rowsOf(given).length,
    description:
      "What stands in the first field of each row now, in the order of the call, written as in was; empty where that is nothing, or is a person, a page or anything else was has no words for.",
    of: ["body.entries.id"],
    read: (given, at) =>
      Effect.all([fieldsNow(at, given), rowsNow(at, given)]).pipe(
        Effect.map(([fields, rows]) => {
          const first = known(fields[0]?.id);
          return first === undefined
            ? undefined
            : all(
                rows.map((values) => {
                  const held = values?.[first];
                  return held === undefined ? undefined : (heldIn(held) ?? "");
                })
              );
        })
      ),
  }),
  was: several<Site, Fails, Needs>({
    count: (given) => cellsOf(given).length,
    description: `What each cell the call writes holds now, in its order, from confluence::api::get-database-entry-by-id: a text's plain, followed by${FORMATTED} when it has a rich one, which the new text takes away; a number or a date as it is; a checkbox as yes or no; the labels of a select, with a comma between; empty for an empty one.`,
    of: [],
    read: (given, at) =>
      rowsNow(at, given).pipe(
        Effect.map((rows) =>
          all(
            cellsOf(given).map(({ field, row }) => heldIn(rows[row]?.[field]))
          )
        )
      ),
  }),
};
