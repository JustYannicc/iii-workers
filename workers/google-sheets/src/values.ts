import { given } from "connect/service";
// The handlers of google-sheets::values::* by A1 range: each is one request through connect, decoded
// with what Google answers and shaped into the function's output (answers.ts). Reads are kept
// under the maxCells setting; the wide event gets the spreadsheet's id and counts.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { cappedAll, noteWrite, updated, updatedAll } from "./answers.ts";
import {
  batchClearValues,
  appendValues,
  batchGetValues,
  batchUpdateValues,
  clearValues,
  describeAnyFormula,
  getValues,
  updateAnyFormula,
  updateValues,
} from "./contracts.ts";
import { reachingFormulas } from "./contracts/shared.ts";
import {
  AppendValuesResponse,
  BatchClearValuesResponse,
  BatchUpdateValuesResponse,
  ClearValuesResponse,
  MatchedValueRanges,
  SPREADSHEET,
  UpdateValuesResponse,
  ValueRange,
  VALUES,
} from "./google.ts";
import { service } from "./service.ts";

export const getValuesLive = implement(getValues, (input) =>
  service
    .send({
      account: input.account,
      method: "GET",
      params: { range: input.range, spreadsheetId: input.spreadsheet_id },
      path: VALUES,
      query: {
        dateTimeRenderOption: input.date_time_render_option,
        majorDimension: input.major_dimension,
        valueRenderOption: input.value_render_option,
      },
    })
    .pipe(
      service.as(ValueRange),
      Effect.flatMap((answer) => cappedAll(input.spreadsheet_id, [answer])),
      // One range asked, one answered.
      Effect.flatMap(([values]) =>
        values === undefined
          ? Effect.die("no range answered")
          : Effect.succeed(values)
      )
    )
);

/**
 * The ranges in the order asked. Google's batchGetByDataFilter promises no order, and answers a
 * range matched by two filters once, naming both: each answer is found by the filters it names.
 * Should an asked range be named by no answer, Google's own order is kept.
 */
export const inAskedOrder = (
  asked: readonly string[],
  answer: typeof MatchedValueRanges.Type
): ValueRange[] => {
  const matched = answer.valueRanges ?? [];
  const found = asked.map(
    (range) =>
      matched.find((each) =>
        (each.dataFilters ?? []).some((filter) => filter.a1Range === range)
      )?.valueRange
  );
  return found.every((each) => each !== undefined)
    ? found
    : matched.map((each) => each.valueRange);
};

// values:batchGet takes each range as a repeated `ranges` query key, which connect cannot send;
// batchGetByDataFilter takes them in a JSON body, as A1 filters, and answers their values.
export const batchGetValuesLive = implement(batchGetValues, (input) =>
  service
    .send({
      account: input.account,
      body: given({
        dataFilters: input.ranges.map((range) => ({ a1Range: range })),
        dateTimeRenderOption: input.date_time_render_option,
        majorDimension: input.major_dimension,
        valueRenderOption: input.value_render_option,
      }),
      method: "POST",
      params: { spreadsheetId: input.spreadsheet_id },
      path: `${SPREADSHEET}/values:batchGetByDataFilter`,
      reads: true,
    })
    .pipe(
      service.as(MatchedValueRanges),
      Effect.flatMap((answer) =>
        cappedAll(input.spreadsheet_id, inAskedOrder(input.ranges, answer))
      ),
      Effect.map((ranges) => ({ ranges }))
    )
);

const update = (input: typeof updateValues.input.Type) =>
  service
    .send({
      account: input.account,
      body: given({
        majorDimension: input.major_dimension,
        range: input.range,
        values: input.rows,
      }),
      method: "PUT",
      params: { range: input.range, spreadsheetId: input.spreadsheet_id },
      path: VALUES,
      query: { valueInputOption: input.value_input_option ?? "RAW" },
    })
    .pipe(
      service.as(UpdateValuesResponse),
      Effect.map((answer) => updated(answer, input.range)),
      Effect.tap((done) =>
        noteWrite(input.spreadsheet_id, { updated: { cells: done.cells } })
      )
    );

export const updateValuesLive = implement(updateValues, update);

export const updateAnyFormulaLive = implement(updateAnyFormula, (input) =>
  Effect.gen(function* anyFormula() {
    yield* requirePersonApproval(updateAnyFormula);
    return yield* update({ ...input, value_input_option: "USER_ENTERED" });
  })
);

/** Characters nobody sees, that turn the direction of what follows them, or that end its line. */
const UNSEEN =
  /[\u0085\u00AD\u061C\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/gu;
const quoted = (words: string, most = words.length) =>
  JSON.stringify(
    words.length > most ? `${words.slice(0, most)}…` : words
  ).replaceAll(
    UNSEEN,
    (unseen) => `\\u${unseen.codePointAt(0)?.toString(16).padStart(4, "0")}`
  );

/** A range as the line shows it: a long tab name is cut, the cells after it stay in sight. */
const shownRange = (range: string) => {
  const cells = range.lastIndexOf("!") + 1;
  const tab = range.slice(0, Math.max(0, cells - 1));
  return quoted(
    `${tab.length > 24 ? `${tab.slice(0, 24)}…` : tab}${cells === 0 ? "" : "!"}${range.length - cells > 40 ? `${range.slice(cells, cells + 40)}…` : range.slice(cells)}`
  );
};
const counted = (many: number, what: string) =>
  `${many} ${what}${many === 1 ? "" : "s"}`;

// Where it is typed comes first and is kept short: the gate cuts a long line at its end, and the
// card beside it has the whole call.
export const describeAnyFormulaLive = implementDescription(
  describeAnyFormula,
  (input: typeof updateAnyFormula.input.Type) => {
    const reaching = reachingFormulas(input.rows);
    const others =
      input.rows.flat().filter((cell) => cell !== null).length -
      reaching.length;
    const account =
      input.account === undefined
        ? "default account"
        : `account ${quoted(input.account, 24)}`;
    return `Type into Google Sheets, ${shownRange(input.range)} of ${input.spreadsheet_id}, ${account}, over what is there: ${counted(others, "other cell")} and ${counted(reaching.length, "formula")} that may send cells elsewhere${reaching.length === 0 ? "" : `: ${reaching.map((formula) => quoted(formula)).join(", ")}`}`;
  }
);

export const batchUpdateValuesLive = implement(batchUpdateValues, (input) =>
  service
    .send({
      account: input.account,
      body: {
        data: input.data.map((each) =>
          given({
            majorDimension: each.major_dimension,
            range: each.range,
            values: each.rows,
          })
        ),
        valueInputOption: input.value_input_option ?? "RAW",
      },
      method: "POST",
      params: { spreadsheetId: input.spreadsheet_id },
      path: `${SPREADSHEET}/values:batchUpdate`,
    })
    .pipe(
      service.as(BatchUpdateValuesResponse),
      Effect.map((answer) =>
        updatedAll(
          answer,
          input.data.map((each) => each.range)
        )
      ),
      Effect.tap((done) =>
        noteWrite(input.spreadsheet_id, {
          ranges: input.data.length,
          updated: { cells: done.cells },
        })
      )
    )
);

export const appendValuesLive = implement(appendValues, (input) =>
  service
    .send({
      account: input.account,
      body: { range: input.range, values: input.rows },
      method: "POST",
      params: { range: input.range, spreadsheetId: input.spreadsheet_id },
      path: `${VALUES}:append`,
      query: {
        insertDataOption: input.insert_data_option ?? "INSERT_ROWS",
        valueInputOption: input.value_input_option ?? "RAW",
      },
    })
    .pipe(
      service.as(AppendValuesResponse),
      Effect.map((answer) => ({
        ...updated(answer.updates, input.range),
        // Google answers an empty tableRange, or none, when it found no table.
        table_range:
          answer.tableRange === undefined || answer.tableRange === ""
            ? null
            : answer.tableRange,
      })),
      Effect.tap((done) =>
        noteWrite(input.spreadsheet_id, { updated: { cells: done.cells } })
      )
    )
);

export const clearValuesLive = implement(clearValues, (input) =>
  service
    .send({
      account: input.account,
      body: {},
      method: "POST",
      params: { range: input.range, spreadsheetId: input.spreadsheet_id },
      path: `${VALUES}:clear`,
    })
    .pipe(
      service.as(ClearValuesResponse),
      Effect.map((answer) => ({
        cleared_range: answer.clearedRange ?? input.range,
        spreadsheet_id: answer.spreadsheetId,
      })),
      Effect.tap(() => noteWrite(input.spreadsheet_id, { cleared: true }))
    )
);

export const batchClearValuesLive = implement(batchClearValues, (input) =>
  service
    .send({
      account: input.account,
      body: { ranges: input.ranges },
      method: "POST",
      params: { spreadsheetId: input.spreadsheet_id },
      path: `${SPREADSHEET}/values:batchClear`,
    })
    .pipe(
      service.as(BatchClearValuesResponse),
      Effect.map((answer) => ({
        cleared_ranges: answer.clearedRanges ?? [],
        spreadsheet_id: answer.spreadsheetId,
      })),
      Effect.tap((done) =>
        noteWrite(input.spreadsheet_id, {
          cleared: true,
          ranges: done.cleared_ranges.length,
        })
      )
    )
);
