// Which of Google's batchUpdate requests google-sheets::spreadsheets::batch-update takes: those that
// change what is inside a spreadsheet, its title and settings included, which gives nobody access to
// it, and no formula that may reach outside. Lists of what may go, never of what may not: Google adds
// kinds and fields, and one nobody looked at must not run.
// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/request
import { Schema } from "effect";
import { fieldNames, whyNotTaken } from "google-suite/fields";
import { staysInside } from "google-suite/formulas";
import { fieldName } from "google-suite/words";

import { FIELDS } from "./google-fields.ts";
import { whyNotOver } from "./replaces.ts";

export const REQUESTS = [
  "addBanding",
  "addChart",
  "addConditionalFormatRule",
  "addDimensionGroup",
  "addFilterView",
  "addNamedRange",
  "addSheet",
  "addSlicer",
  "addTable",
  "appendCells",
  "appendDimension",
  "autoResizeDimensions",
  "clearBasicFilter",
  "copyPaste",
  "createDeveloperMetadata",
  "cutPaste",
  "deleteBanding",
  "deleteConditionalFormatRule",
  "deleteDeveloperMetadata",
  "deleteDimension",
  "deleteDimensionGroup",
  "deleteDuplicates",
  "deleteEmbeddedObject",
  "deleteFilterView",
  "deleteNamedRange",
  "deleteRange",
  "deleteSheet",
  "deleteTable",
  "duplicateFilterView",
  "duplicateSheet",
  "insertDimension",
  "insertRange",
  "mergeCells",
  "moveDimension",
  "randomizeRange",
  "repeatCell",
  "setBasicFilter",
  "setDataValidation",
  "sortRange",
  "trimWhitespace",
  "unmergeCells",
  "updateBanding",
  "updateBorders",
  "updateCells",
  "updateChartSpec",
  "updateConditionalFormatRule",
  "updateDeveloperMetadata",
  "updateDimensionGroup",
  "updateDimensionProperties",
  "updateEmbeddedObjectBorder",
  "updateEmbeddedObjectPosition",
  "updateFilterView",
  "updateNamedRange",
  "updateSheetProperties",
  "updateSlicerSpec",
  "updateSpreadsheetProperties",
  "updateTable",
] as const;
const taken: ReadonlySet<string> = new Set(REQUESTS);

const PROTECTION = "use google-sheets::protected-ranges::change";
const UNREAD =
  "it may make a formula nobody has read: write the cells with google-sheets::values::update";
const CHARGED =
  "each query of a connected database is charged to a Google Cloud project, so a person sets it up in Google Sheets";

/** Why each other kind is not taken, and what does it instead. */
const ELSEWHERE: ReadonlyMap<string, string> = new Map([
  ["addCommentReply", "use google-drive::replies::create"],
  ["addDataSource", CHARGED],
  ["addProtectedRange", PROTECTION],
  ["autoFill", UNREAD],
  ["cancelDataSourceRefresh", CHARGED],
  ["deleteComment", "use google-drive::comments::delete"],
  ["deleteCommentReply", "use google-drive::replies::delete"],
  ["deleteDataSource", CHARGED],
  ["deleteProtectedRange", PROTECTION],
  ["findReplace", UNREAD],
  ["insertComment", "use google-drive::comments::create"],
  ["pasteData", UNREAD],
  ["refreshDataSource", CHARGED],
  ["textToColumns", UNREAD],
  ["updateCommentPost", "use google-drive::comments::update"],
  ["updateDataSource", CHARGED],
  ["updateProtectedRange", PROTECTION],
]);

/** A copy of these brings no formula along. */
const PASTES: ReadonlySet<string> = new Set(["PASTE_FORMAT", "PASTE_VALUES"]);

export const requestNames = () => [
  ...fieldNames(FIELDS),
  ...ELSEWHERE.keys(),
  ...PASTES,
];

type Json = typeof Schema.Json.Type;
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const isText = Schema.is(Schema.String);

const SheetId = Schema.optionalKey(Schema.Int);
const isDeletion = Schema.is(Schema.Struct({ sheetId: SheetId }));
const isDuplicate = Schema.is(Schema.Struct({ sourceSheetId: SheetId }));
/** The tab a request deletes. Google leaves out the id of the tab whose id is 0. */
export const tabDeleted = ({ deleteSheet }: Readonly<Record<string, Json>>) =>
  isDeletion(deleteSheet) ? (deleteSheet.sheetId ?? 0) : undefined;
/** The tab a request deletes or copies. */
export const tabTaken = (request: Readonly<Record<string, Json>>) =>
  isDuplicate(request.duplicateSheet)
    ? (request.duplicateSheet.sourceSheetId ?? 0)
    : tabDeleted(request);

const REACHES =
  "a formula in it uses a function that may reach outside the spreadsheet, or one that is not Google's by its English name: google-sheets::values::update-any-formula types one into a cell once the person approved it";

/** The fields Google reads a formula from, with its sign or, for all it says, without. */
const FORMULAS: ReadonlySet<string> = new Set([
  "ExtendedValue.formulaValue",
  "InterpolationPoint.value",
  "PivotValue.formula",
]);
/**
 * The fields Google reads as if typed into a cell: a rule's value. Google does not say how it reads the
 * name of a table's column, which stands in a cell, so it counts as one.
 */
const TYPED: ReadonlySet<string> = new Set([
  "ConditionValue.userEnteredValue",
  "TableColumnProperties.columnName",
]);

/**
 * A field named in a mask is emptied when the request gives no value for it, so one that is not taken
 * is not named there either. Google takes it as data_source_table too.
 */
const isElsewhere = (name: string) =>
  /^(?:chipruns|datasource|importfunctions)/u.test(
    name.replaceAll("_", "").toLowerCase()
  );

/**
 * Refuses a formula that may reach outside the spreadsheet, wherever Google reads one, and one that
 * is no text, which nobody could read for that. An address is text too.
 */
const whyNotHeld = (type: string, field: string, held: Json) => {
  const at = `${type}.${field}`;
  const isFormula = FORMULAS.has(at);
  if (!isFormula && !TYPED.has(at) && field !== "uri" && field !== "fields") {
    return;
  }
  if (!isText(held)) {
    return `${field} in Google's ${type} is written as text`;
  }
  if (field === "fields") {
    return held.split(/\W+/u).some(isElsewhere)
      ? "its fields name a connected database, smart chips or the setting that lets formulas reach outside: a person changes those in Google Sheets"
      : undefined;
  }
  const typed = isFormula && !held.startsWith("=") ? `=${held}` : held;
  return field === "uri" || staysInside(typed) ? undefined : REACHES;
};

export const GoogleRequest = Schema.Record(Schema.String, Schema.Json)
  .check(
    Schema.makeFilter((request) => {
      const kinds = Object.keys(request);
      const [kind = ""] = kinds;
      const other = kinds.find((each) => !taken.has(each));
      if (other !== undefined) {
        const instead = ELSEWHERE.get(other);
        return instead === undefined
          ? `it takes no request ${fieldName(other)}`
          : `it takes no ${other}: ${instead}`;
      }
      if (kinds.length !== 1) {
        return "each request has one key, its kind, such as addSheet";
      }
      const body = request[kind];
      // Google may read a list of one as that one, which nothing here looked into.
      if (!isObject(body)) {
        return `${kind} holds one object with Google's fields`;
      }
      if (kind === "copyPaste") {
        const type = body.pasteType;
        if (!isText(type) || !PASTES.has(type)) {
          return "copyPaste takes pasteType PASTE_VALUES or PASTE_FORMAT: any other may copy a formula onto cells it was not written for";
        }
      }
      // Google reads a number written as text too; the worker looks at that tab first, so it has to.
      if (
        (kind === "deleteSheet" || kind === "duplicateSheet") &&
        tabTaken(request) === undefined
      ) {
        return `${kind} names its tab by a whole number, as google-sheets::spreadsheets::get gives it`;
      }
      return (
        whyNotTaken(FIELDS, "Request", request, whyNotHeld) ??
        whyNotOver(kind, body) ??
        true
      );
    })
  )
  .annotate({
    description:
      "One Request as Google documents it: a single key naming its kind (addSheet, deleteSheet, updateSheetProperties, repeatCell, updateCells, mergeCells, updateBorders, insertDimension, deleteDimension, autoResizeDimensions, addConditionalFormatRule, setDataValidation, sortRange, addChart, addNamedRange, createDeveloperMetadata and the like), and its body in Google's own camelCase fields. Protected ranges are google-sheets::protected-ranges::change; a comment, a smart chip, a connected database, pasted or filled data, and a formula that may reach outside the spreadsheet are refused. https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/request",
  });
