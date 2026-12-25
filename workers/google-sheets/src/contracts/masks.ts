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
  "updateDimensionProperties.hiddenByFilter",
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

/**
 * Kinds whose * also covers what this worker does not take: a cell's chips and connected table, and the
 * spreadsheet's setting that lets formulas reach outside. Each with Google's type of what it is about.
 */
const NO_STAR: ReadonlyMap<string, string> = new Map([
  ["repeatCell", "CellData"],
  ["updateCells", "CellData"],
  ["updateSpreadsheetProperties", "SpreadsheetProperties"],
]);
/** Far more than every field of any kind takes. */
const LONGEST = 4000;

const whyNotMask = (kind: string, mask: string) => {
  if (mask.length > LONGEST) {
    return `${kind}: fields is longer than ${LONGEST} characters`;
  }
  const type = NO_STAR.get(kind);
  const isStarred = mask.split(",").some((path) => path.trim() === "*");
  return type !== undefined && isStarred
    ? `${kind}: name the fields in place of *, which also covers what this worker does not take: ${[...(FIELDS.get(type)?.keys() ?? [])].filter((name) => name !== "defaultFormat").join(", ")}`
    : undefined;
};

/**
 * What a request resets, by its kind and the field: `unsaid` what its mask names without a value, and
 * `emptied` what an empty cell says itself. Or why its mask is not taken.
 */
export const resetIn = (
  kind: string,
  body: Json | undefined
):
  | string
  | {
      readonly emptied: readonly string[];
      readonly unsaid: readonly string[];
    } => {
  if (!isObject(body) || body.fields === undefined) {
    return { emptied: [], unsaid: [] };
  }
  const { fields } = body;
  const why = isText(fields) ? whyNotMask(kind, fields) : undefined;
  if (why !== undefined) {
    return why;
  }
  const mask = isText(fields) ? spelledOut(fields) : fields;
  const reset = new Set<string>();
  const emptied = new Set<string>();
  for (const [type, thing] of maskedIn(kind, body)) {
    const unset = unsetBy(FIELDS, type, thing, mask, twinOf);
    if (isText(unset)) {
      return `${kind}: ${unset}`;
    }
    const into = isEmptyCell(type, thing) ? emptied : reset;
    for (const path of unset) {
      into.add(`${kind}.${path}`);
    }
  }
  // Of two names for one thing, one is enough.
  const unsaid = [...reset].filter(
    (path) =>
      !ITS_OWN.has(path) &&
      !(path.endsWith("Style") && reset.has(path.slice(0, -"Style".length))) &&
      !(
        path.endsWith(".criteria") &&
        reset.has(path.replace(/criteria$/u, "filterSpecs"))
      )
  );
  return { emptied: [...emptied], unsaid };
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
