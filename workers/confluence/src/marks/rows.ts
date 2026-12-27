// Rows of a database. Whoever sees it sees them at once, automation can start from it, and Atlassian
// has no function that takes a row away again. What a cell held is in the database's version history for
// 30 days, from which a person gets it back as a new database, not in its place.
// https://support.atlassian.com/confluence-cloud/docs/database-version-history/
// https://community.atlassian.com/forums/Confluence-articles/Automation-for-Confluence-Support-for-Databases-is-here/ba-p/2693938
import { cut, listAt, textAt, valueAt, whole, wholeList } from "atlassian";
import type { Given, LineOf } from "atlassian";
import { Effect, Predicate } from "effect";
import type { Schema } from "effect";

import { asks, idAt } from "../names/reads.ts";
import type { Site } from "../names/reads.ts";
import {
  cellsOf,
  fieldsOf,
  optionsIn,
  replaced,
  rowsNow,
  rowsOf,
  written,
} from "../names/rows.ts";
import { read, titled } from "../names/things.ts";
import { hasOnly } from "../shows.ts";
import { markOf } from "../storage-holds.ts";
import { the } from "./pages.ts";
import type { ConfluenceMarks } from "./refusing.ts";

const DATABASE = titled(read("database"));

const EMPTIED = "nothing";
const orNothing = (words: string, most: number) =>
  words === "" ? EMPTIED : cut(words, most);

/** What stands under `field` of a value that has only its type beside it; undefined otherwise. */
const heldUnder = (value: Schema.Json, field: string) =>
  hasOnly(value, ["type", field]) ? valueAt(value, field) : undefined;
/** The options a select gets, by their labels, one for each. */
const chosenIn = (value: Schema.Json, labels: readonly string[]) => {
  const held = heldUnder(value, "value");
  const chosen = listAt(value, "value");
  if (held === null || (Array.isArray(held) && chosen.length === 0)) {
    return EMPTIED;
  }
  return held !== undefined &&
    chosen.length > 0 &&
    chosen.length === labels.length &&
    chosen.every((option) => hasOnly(option, ["id"]))
    ? wholeList(labels)
    : undefined;
};
/** What a cell gets, in words; undefined for a value nobody could say. */
const givenTo = (
  value: Schema.Json,
  labels: readonly string[],
  most: number
): string | undefined => {
  const type = textAt(value, "type");
  if (type === "select") {
    return chosenIn(value, labels);
  }
  const held = heldUnder(value, type === "text" ? "plain" : "value");
  if (type === "checkbox") {
    const said = held === true ? "yes" : "no";
    return held === null || Predicate.isBoolean(held) ? said : undefined;
  }
  if (held !== null && !Predicate.isString(held)) {
    return;
  }
  const words = held ?? "";
  if (type === "text") {
    return orNothing(words, most);
  }
  const said = words === "" ? EMPTIED : whole(words);
  return type === "date" || type === "number" ? said : undefined;
};

type Said = Pick<LineOf<string>, "given" | "most" | "names">;
/** Each cell with its field's name, what it gets and what it was; labels of options come in turn. */
const cellsSaid = ({ given, most, names }: Said) => {
  const ids = fieldsOf(given);
  let taken = 0;
  return cellsOf(given).map(({ field, row, value }, at) => {
    const count = optionsIn(value).length;
    const labels = names("options").slice(taken, taken + count);
    taken += count;
    return {
      field: whole(names("fields")[ids.indexOf(field)] ?? ""),
      gets: givenTo(value, labels, most) ?? "",
      row,
      was: orNothing(names("was")[at] ?? "", most),
    };
  });
};

/** The shortest texts a line is tried with, and the most cells it then still says one by one. */
const NO_ROOM = 12;
const FEW = 3;
/** Many cells as their number and where they stand; the mark tells one call from another. */
const inShort = ({ given, most, names }: Said) =>
  most <= NO_ROOM && cellsOf(given).length > FEW
    ? `${cellsOf(given).length} cells in ${wholeList(names("fields"))} (content ${markOf(JSON.stringify(given.body))}): read them in the call first`
    : undefined;

const ofRow = (given: Given, row: number) =>
  cellsOf(given).filter((cell) => cell.row === row).length;
const rowCount = (count: number) => (count === 1 ? "1 row" : `${count} rows`);

/** Why a call's rows are refused: it has none, one says nothing, or something nobody could say. */
const badRows = (fields: readonly string[]) => (given: Given) => {
  const rows = rowsOf(given);
  const ids = rows.flatMap((row) => textAt(row, "id") ?? []);
  if (
    rows.length === 0 ||
    rows.some((row, at) => !hasOnly(row, fields) || ofRow(given, at) === 0) ||
    (fields.includes("id") && ids.length !== rows.length)
  ) {
    return `body.entries has to be a list of { ${fields.join(", ")} }, each with a value`;
  }
  if (new Set(ids).size !== ids.length) {
    return "body.entries names a row twice";
  }
  const wrong = cellsOf(given).find(
    ({ value }) => givenTo(value, optionsIn(value), NO_ROOM) === undefined
  );
  return wrong === undefined
    ? undefined
    : "body.entries holds a value that is no text, number, checkbox, date or select as Atlassian writes one";
};

/** What the cells an update writes hold now, by row and field, as Confluence answers them. */
const before = (given: Given, at: Site) =>
  rowsNow(at, given).pipe(
    Effect.map((rows) =>
      rowsOf(given).map((entry, row) => ({
        id: idAt({ entry }, "entry.id"),
        values: Object.fromEntries(
          cellsOf(given)
            .filter((cell) => cell.row === row)
            .map(({ field }) => [field, rows[row]?.[field] ?? null])
        ),
      }))
    )
  );

export const rows: ConfluenceMarks = {
  "api::create-database-entries": {
    asks: asks<string>({
      names: { ...DATABASE, ...written },
      said: ["body.entries", "id"],
      says: (call) => {
        const cells = cellsSaid(call);
        const each = rowsOf(call.given).map((_, row) =>
          cells
            .filter((cell) => cell.row === row)
            .map(({ field, gets }) => `${field} ${gets}`)
            .join(", ")
        );
        return `Add ${rowCount(each.length)} to ${the("database", call)}, for everyone who sees it; only a person can remove them: ${inShort(call) ?? each.join("; ")}. Fields left out may get defaults`;
      },
    }),
    mark: "sends",
    refusedFor: badRows(["values"]),
    why: "Whoever sees the database sees the rows, and automation can start from them.",
  },
  "api::update-database-entries": {
    asks: asks<string>({
      names: { ...DATABASE, ...replaced, ...written },
      said: ["body.entries", "id"],
      says: (call) => {
        const cells = cellsSaid(call);
        const each = rowsOf(call.given).map((entry, row) => {
          const name = call.names("rows")[row] ?? "";
          const changed = cells
            .filter((cell) => cell.row === row)
            .map(({ field, gets, was }) => `${field} from ${was} to ${gets}`);
          return `in ${name === "" ? `the row ${whole(textAt(entry, "id") ?? "")}` : cut(name, call.most, whole)} ${changed.join(", ")}`;
        });
        return `Change ${rowCount(each.length)} of ${the("database", call)}, for everyone who sees it: ${inShort(call) ?? each.join("; ")}`;
      },
    }),
    before,
    mark: "sends",
    refusedFor: badRows(["id", "values"]),
    why: "Whoever sees the database sees the change, and automation can start from it.",
  },
};
