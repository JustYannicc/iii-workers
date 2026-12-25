// What the masks of a batch reset: a field that `fields` names and that has no value goes back to
// Google's default.
// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/request
import { Option, Schema } from "effect";
import { isFieldOf, knownAmong, unsetBy } from "google-suite/fields";

import { FIELDS } from "./google-fields.ts";
import { twinOf } from "./twins.ts";

type Json = typeof Schema.Json.Type;
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const isText = Schema.is(Schema.String);

/**
 * What the mask of each kind is about: Google's type, and where it stands in the request. Not here:
 * appendCells, which writes below what is there.
 */
const MASKED: ReadonlyMap<string, readonly [type: string, ...at: string[]]> =
  new Map([
    ["repeatCell", ["CellData", "cell"]],
    ["updateBanding", ["BandedRange", "bandedRange"]],
    ["updateDeveloperMetadata", ["DeveloperMetadata", "developerMetadata"]],
    ["updateDimensionGroup", ["DimensionGroup", "dimensionGroup"]],
    ["updateDimensionProperties", ["DimensionProperties", "properties"]],
    ["updateEmbeddedObjectBorder", ["EmbeddedObjectBorder", "border"]],
    [
      "updateEmbeddedObjectPosition",
      ["OverlayPosition", "newPosition", "overlayPosition"],
    ],
    ["updateFilterView", ["FilterView", "filter"]],
    ["updateNamedRange", ["NamedRange", "namedRange"]],
    ["updateSheetProperties", ["SheetProperties", "properties"]],
    ["updateSlicerSpec", ["SlicerSpec", "spec"]],
    ["updateSpreadsheetProperties", ["SpreadsheetProperties", "properties"]],
    ["updateTable", ["Table", "table"]],
  ]);

/** What says which thing is meant, or what it is: no request changes it, so a mask of * does not either. */
const ITS_OWN: ReadonlySet<string> = new Set([
  "updateBanding.bandedRangeId",
  "updateDeveloperMetadata.metadataId",
  "updateFilterView.filterViewId",
  "updateNamedRange.namedRangeId",
  "updateSheetProperties.sheetId",
  "updateSheetProperties.sheetType",
  "updateTable.tableId",
]);

const NESTED = /(?<before>[\w.*]+)\((?<inside>[^()]*)\)/u;
/** `a(b,c),d` as Google also reads it: `a.b,a.c,d`. */
const spelledOut = (mask: string): string => {
  const found = NESTED.exec(mask);
  if (found?.groups === undefined) {
    return mask;
  }
  const { before = "", inside = "" } = found.groups;
  const paths = inside.split(",").map((path) => `${before}.${path.trim()}`);
  const { index } = found;
  return spelledOut(
    `${mask.slice(0, index)}${paths.join(",")}${mask.slice(index + found[0].length)}`
  );
};

const decodeRows = Schema.decodeUnknownOption(
  Schema.Array(
    Schema.Struct({ values: Schema.optionalKey(Schema.Array(Schema.Json)) })
  )
);
const cellsIn = (rows: Json | undefined) =>
  Option.getOrElse(decodeRows(rows), () => []).flatMap(
    ({ values = [] }) => values
  );

/** The things a request's mask is about, with Google's type of them. */
const maskedIn = (
  kind: string,
  body: Readonly<Record<string, Json>>
): readonly (readonly [type: string, thing: Json | undefined])[] => {
  if (kind === "updateCells") {
    return cellsIn(body.rows).map((cell) => ["CellData", cell] as const);
  }
  const [type, ...at] = MASKED.get(kind) ?? [];
  if (type === undefined) {
    return [];
  }
  let thing: Json | undefined = body;
  for (const name of at) {
    thing = isObject(thing) ? thing[name] : undefined;
  }
  return [[type, thing]];
};

const isEmptyCell = (type: string, thing: Json | undefined) =>
  type === "CellData" && isObject(thing) && Object.keys(thing).length === 0;
const CELL_FIELDS = [...(FIELDS.get("CellData")?.keys() ?? [])].join(", ");

/** The fields a request resets without a value, by its kind and theirs, or why its mask is not taken. */
export const resetIn = (
  kind: string,
  body: Json | undefined
): readonly string[] | string => {
  if (!isObject(body) || body.fields === undefined) {
    return [];
  }
  const mask = isText(body.fields) ? spelledOut(body.fields) : body.fields;
  const reset = new Set<string>();
  for (const [type, thing] of maskedIn(kind, body)) {
    const unset = unsetBy(FIELDS, type, thing, mask, twinOf);
    if (isText(unset)) {
      return `${kind}: ${unset}`;
    }
    // An empty cell says itself that it is emptied, of what the mask names one by one.
    if (isEmptyCell(type, thing)) {
      if (isText(mask) && mask.split(",").some((path) => path.trim() === "*")) {
        return `${kind}: an empty cell is emptied of the fields that fields names, so name them in place of *: ${CELL_FIELDS}`;
      }
      continue;
    }
    for (const path of unset) {
      reset.add(`${kind}.${path}`);
    }
  }
  // Of two names for one thing, one is enough.
  return [...reset].filter(
    (path) =>
      !ITS_OWN.has(path) &&
      !(path.endsWith("Style") && reset.has(path.slice(0, -"Style".length))) &&
      !(
        path.endsWith(".criteria") &&
        reset.has(path.replace(/criteria$/u, "filterSpecs"))
      )
  );
};

/** What a call says that Google has under that name, which a message may repeat. */
export const knownResets = (names: readonly string[]) =>
  knownAmong(names, (kind, path) => {
    const type = {
      setBasicFilter: "BasicFilter",
      updateCells: "CellData",
      updateChartSpec: "ChartSpec",
    }[kind];
    return isFieldOf(FIELDS, type ?? MASKED.get(kind)?.[0], path);
  });

/** Names of a call's that nothing takes away, for the message that refuses it. */
export const saidWrongly = (names: readonly string[]) => {
  const known = knownResets(names);
  return known.length === 0 ? "something" : known.join(", ");
};
