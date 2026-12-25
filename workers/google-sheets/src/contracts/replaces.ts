// What a request of a batch replaces that nobody would read in it: cells its rows do not reach, the
// rule in the place of a new one, a rule taken away, a field its mask names without a value, and what a
// chart or a tab's filter has beyond its new form.
// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/request
import { Option, Schema } from "effect";

import { resetIn, saidWrongly } from "./masks.ts";

type Json = typeof Schema.Json.Type;
type Request = Readonly<Record<string, Json>>;

const Index = Schema.optionalKey(Schema.Int);
/** A range with its ends. */
const isEnded = Schema.is(
  Schema.Struct({
    endColumnIndex: Schema.Int,
    endRowIndex: Schema.Int,
    startColumnIndex: Index,
    startRowIndex: Index,
  })
);
const areRows = Schema.is(
  Schema.Array(
    Schema.Struct({ values: Schema.optionalKey(Schema.Array(Schema.Json)) })
  )
);
const isRanged = Schema.is(
  Schema.Struct({ range: Schema.Json, rows: Schema.optionalKey(Schema.Json) })
);
const isText = Schema.is(Schema.String);
const isRuled = Schema.is(Schema.Struct({ rule: Schema.Json }));
const isWhole = Schema.is(Schema.Int);
const decodeRanges = Schema.decodeUnknownOption(
  Schema.Struct({
    ranges: Schema.Array(
      Schema.Struct({ sheetId: Schema.optionalKey(Schema.Json) })
    ),
  })
);

/** Only of values is a range emptied by the function for them, too. */
const emptying = (fields: Json | undefined) =>
  isText(fields) && /^\s*user_?entered_?value\s*$/iu.test(fields)
    ? "To empty cells use google-sheets::values::clear, or repeatCell with cell {} and the same fields"
    : "To empty cells use repeatCell with cell {} and the same fields";

/** Why the rows do not have a cell for every one of the range; undefined when they do. */
const whyNotFilled = (
  range: Json,
  rows: Json,
  instead: string
): string | undefined => {
  if (!isEnded(range)) {
    return `updateCells empties what its rows leave out of its range, and this one does not say in whole numbers where it ends: give the range its endRowIndex and endColumnIndex, or start in place of range. ${instead}`;
  }
  const height = range.endRowIndex - (range.startRowIndex ?? 0);
  const width = range.endColumnIndex - (range.startColumnIndex ?? 0);
  const cells = areRows(rows)
    ? rows.map(({ values = [] }) => values.length)
    : [];
  return cells.length >= height && cells.every((many) => many >= width)
    ? undefined
    : `updateCells empties what its rows leave out of its range: the range wants ${height} rows of ${width} cells, and rows has ${cells.length}${cells.length === 0 ? "" : `, the shortest of ${Math.min(...cells)} cells`}. Give all of them, a smaller range, or start in place of range. ${instead}`;
};

/** A whole number as Google takes it, as text too; undefined for any other, and for one left out. */
const numberIn = (value: Json | undefined) =>
  isWhole(value) || (isText(value) && /^\d{1,10}$/u.test(value))
    ? `${value}`
    : undefined;

/** The tab a rule is on: its ranges say it, and `sheetId` only where they do not. */
const tabOfRule = (rule: Json, sheetId: Json | undefined) => {
  const { ranges } = Option.getOrElse(decodeRanges(rule), () => ({
    ranges: [],
  }));
  const tabs = new Set(ranges.map((range) => numberIn(range.sheetId)));
  const [tab] = tabs;
  if (tabs.size > 1) {
    return;
  }
  return tab ?? numberIn(sheetId);
};

/** Two requests that say what one would replace unsaid; a number nobody gave is asked for, not made up. */
const instead = (body: Readonly<Record<string, Json>>) => {
  const index = numberIn(body.index);
  const tab = tabOfRule(body.rule ?? null, body.sheetId);
  const place = index === undefined ? "index" : `index: ${index}`;
  const on = tab === undefined ? "sheetId" : `sheetId: ${tab}`;
  const unsaid = [
    ...(index === undefined ? ["the rule's index"] : []),
    ...(tab === undefined ? ["the sheetId of the tab it is on"] : []),
  ].join(" and ");
  return `updateConditionalFormatRule with a rule replaces the whole rule in that place. Send two requests in its stead, in this order: { deleteConditionalFormatRule: { ${place}, ${on} } }, then { addConditionalFormatRule: { ${place}, rule } } with the new rule${unsaid === "" ? "" : `. This request does not say ${unsaid}: google-sheets::spreadsheets::structure has it`}`;
};

/** Why a request is not taken for what it would replace, with the way that says it. */
export const whyNotOver = (
  kind: string,
  body: Readonly<Record<string, Json>>
): string | undefined => {
  if (kind === "updateCells") {
    if (body.rows !== undefined && !areRows(body.rows)) {
      return "updateCells takes rows as a list of rows, each with its cells in values";
    }
    return isRanged(body)
      ? whyNotFilled(body.range, body.rows ?? null, emptying(body.fields))
      : undefined;
  }
  return kind === "updateConditionalFormatRule" && isRuled(body)
    ? instead(body)
    : undefined;
};

/** A rule holds cells to a condition; to Google an empty one is none. */
const isRuling = Schema.is(
  Schema.Struct({
    rule: Schema.Struct({
      condition: Schema.Struct({ type: Schema.NonEmptyString }),
    }),
  })
);

/** What the call says of a dropdown or another rule it takes off cells. */
const NO_RULE = "setDataValidation.rule";
/** How each field that a chart, or a tab's filter, loses begins in what the call says. */
export const OF_CHART = "updateChartSpec.";
export const OF_FILTER = "setBasicFilter.";

/** What a batch takes away or resets without naming it in Google's own form. */
export const resets = Schema.optionalKey(
  Schema.Array(Schema.String).annotate({
    description: `What the requests reset or take away, each as its kind and the field: one that a request names in fields, where * is every field, and gives no value, such as updateSheetProperties.tabColor; ${NO_RULE} for a setDataValidation without a rule; and what a chart, or a tab's filter, has now and its new form leaves out, such as ${OF_CHART}title or ${OF_FILTER}sortSpecs. An empty cell says itself that it is emptied of the fields named; cells and the spreadsheet's own properties take no *. A call that takes away another such field, or names what it does not, is refused. Not refused: a field given only in part may lose its other parts, and a shorter list what it leaves out, so name the deepest fields, such as userEnteredFormat.textFormat.bold.`,
  })
);

/** Holds a batch to what it says it takes away; what a chart or a filter loses is known once it is read. */
export const resetsSaid = Schema.makeFilter(
  (input: {
    readonly requests: readonly Request[];
    readonly resets?: readonly string[];
  }) => {
    const done = new Set<string>();
    const emptied = new Set<string>();
    // What cannot be told before Google has said what is there.
    const later: string[] = [];
    for (const [kind, body] of input.requests.flatMap(Object.entries<Json>)) {
      const reset = resetIn(kind, body);
      if (isText(reset)) {
        return reset;
      }
      for (const field of reset.unsaid) {
        done.add(field);
      }
      for (const field of reset.emptied) {
        emptied.add(field);
      }
      if (kind === "setDataValidation" && !isRuling(body)) {
        done.add(NO_RULE);
      }
      if (kind === "updateChartSpec" || kind === "setBasicFilter") {
        later.push(`${kind}.`);
      }
    }
    const said = new Set(input.resets);
    if (done.has(NO_RULE) && !said.has(NO_RULE)) {
      return `setDataValidation without a rule takes the rule off its cells: give one, or say ${NO_RULE} in resets`;
    }
    const unsaid = [...done].filter((field) => !said.has(field));
    if (unsaid.length > 0) {
      return `${unsaid.join(", ")} would go back to Google's default: name in fields only what changes, give a value, or say it in resets`;
    }
    const wrong = [...said].filter(
      (field) =>
        !done.has(field) &&
        !emptied.has(field) &&
        !later.some((kind) => field.startsWith(kind))
    );
    return (
      wrong.length === 0 ||
      `resets names ${saidWrongly(wrong)} that no request takes away`
    );
  }
);
