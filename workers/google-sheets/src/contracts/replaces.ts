// What a request of a batch replaces that nobody would read in it: cells its rows do not reach, the
// rule in the place of a new one, a rule taken away, and what a chart has beyond its new form.
// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/request
import { Schema } from "effect";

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
const isRuled = Schema.is(Schema.Struct({ rule: Schema.Json }));
const isPlaced = Schema.is(Schema.Struct({ index: Index, sheetId: Index }));

const EMPTYING =
  "To empty cells use google-sheets::values::clear, or repeatCell with cell {} and the fields to empty";

/** Why the rows do not have a cell for every one of the range; undefined when they do. */
const whyNotFilled = (range: Json, rows: Json): string | undefined => {
  if (!isEnded(range)) {
    return `updateCells empties what its rows leave out of its range, and this one goes on to the end of the tab: give the range its endRowIndex and endColumnIndex, or start in place of range. ${EMPTYING}`;
  }
  const height = range.endRowIndex - (range.startRowIndex ?? 0);
  const width = range.endColumnIndex - (range.startColumnIndex ?? 0);
  const cells = areRows(rows)
    ? rows.map(({ values = [] }) => values.length)
    : [];
  return cells.length >= height && cells.every((many) => many >= width)
    ? undefined
    : `updateCells empties what its rows leave out of its range: the range wants ${height} rows of ${width} cells, and rows has ${cells.length}${cells.length === 0 ? "" : `, the shortest of ${Math.min(...cells)} cells`}. Give all of them, a smaller range, or start in place of range. ${EMPTYING}`;
};

/** Why a request is not taken for what it would replace, with the way that says it. */
export const whyNotOver = (kind: string, body: Json): string | undefined => {
  if (kind === "updateCells" && isRanged(body)) {
    return whyNotFilled(body.range, body.rows ?? null);
  }
  if (kind !== "updateConditionalFormatRule" || !isRuled(body)) {
    return undefined;
  }
  // Google leaves out a 0.
  const { index = 0, sheetId = 0 } = isPlaced(body) ? body : {};
  return `updateConditionalFormatRule with a rule replaces the whole rule in that place. Send two requests in its stead, in this order: { deleteConditionalFormatRule: { index: ${index}, sheetId: ${sheetId} } }, then { addConditionalFormatRule: { index: ${index}, rule } } with the new rule`;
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
/** How each field that a chart loses begins in what the call says. */
export const OF_CHART = "updateChartSpec.";

/** What a batch takes away without naming it in Google's own form. */
export const resets = Schema.optionalKey(
  Schema.Array(Schema.String).annotate({
    description: `What the requests take away: ${NO_RULE} for a setDataValidation without a rule, and each field a chart has now that its new spec leaves out, such as ${OF_CHART}title. Nothing else belongs in it, and what these two kinds take away unsaid is refused. What a mask (fields) resets is not looked at.`,
  })
);

/** Holds a batch to what it says it takes away; what a chart loses is known once it is read. */
export const resetsSaid = Schema.makeFilter(
  (input: {
    readonly requests: readonly Request[];
    readonly resets?: readonly string[];
  }) => {
    const said = input.resets ?? [];
    const takesRule = input.requests.some(
      ({ setDataValidation }) =>
        setDataValidation !== undefined && !isRuling(setDataValidation)
    );
    if (takesRule && !said.includes(NO_RULE)) {
      return `setDataValidation without a rule takes the rule off its cells: give one, or say ${NO_RULE} in resets`;
    }
    const isChart = input.requests.some(
      (request) => request.updateChartSpec !== undefined
    );
    return (
      said.every((field) =>
        field === NO_RULE ? takesRule : isChart && field.startsWith(OF_CHART)
      ) || "resets names what no request takes away"
    );
  }
);
