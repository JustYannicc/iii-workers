import { given } from "connect/service";
import { byRoute, onItsWay } from "connect/tools";
// The handlers of google-sheets::values::* by A1 range: requests through connect, decoded
// with what Google answers and shaped into the function's output (answers.ts). Reads are kept
// under the maxCells setting; the wide event gets the spreadsheet's id and counts.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { cappedAll, noteWrite, updated, updatedAll } from "./answers.ts";
import { theSpreadsheetNow } from "./as-read.ts";
import {
  batchClearValues,
  appendValues,
  batchGetValues,
  batchUpdateValues,
  clearValues,
  getValues,
  updateAnyFormula,
  updateValues,
} from "./contracts.ts";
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
import { valuesByTools } from "./tools.ts";

export const getValuesLive = implement(getValues, (input) =>
  byRoute({
    api: () =>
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
        .pipe(service.as(ValueRange)),
    tools: () => valuesByTools(input, input.range),
  }).pipe(
    onItsWay(service, input.account),
    Effect.flatMap((answer) =>
      cappedAll(input.spreadsheet_id, [answer], ([first]) => first)
    ),
    // One range asked, one answered.
    Effect.flatMap((values) =>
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
  byRoute({
    api: () =>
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
          Effect.map((answer) => inAskedOrder(input.ranges, answer))
        ),
    tools: () =>
      Effect.forEach(input.ranges, (range) => valuesByTools(input, range), {
        concurrency: 4,
      }),
  }).pipe(
    onItsWay(service, input.account),
    Effect.flatMap((answers) =>
      cappedAll(input.spreadsheet_id, answers, (ranges) => ({ ranges }))
    )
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
    yield* theSpreadsheetNow(
      input.account,
      input.spreadsheet_id,
      input.spreadsheet_title
    );
    return yield* update({ ...input, value_input_option: "USER_ENTERED" });
  })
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
