import { given } from "connect/service";
import { byRoute, onItsWay } from "connect/tools";
// The handlers of google-sheets::values::*-by-data-filter: the cells data filters select, read, written
// and cleared. A filter is sent in Google's shape (google-filters.ts); answers are shaped as
// their A1 counterparts (answers.ts).
import { Effect } from "effect";
import { implement } from "iii-effect";

import { cappedAll, noteWrite, updatedAll } from "./answers.ts";
import {
  batchClearValuesByDataFilter,
  batchGetValuesByDataFilter,
  batchUpdateValuesByDataFilter,
} from "./contracts.ts";
import { filterOf } from "./google-filters.ts";
import {
  BatchClearValuesResponse,
  BatchUpdateValuesResponse,
  MatchedValueRanges,
  SPREADSHEET,
} from "./google.ts";
import { service } from "./service.ts";
import { oneRange, valuesByTools } from "./tools.ts";

/** A values method of a spreadsheet, such as batchGetByDataFilter. */
const valuesMethod = (id: string, method: string) => ({
  params: { method, spreadsheetId: id },
  path: `${SPREADSHEET}/values:{method}`,
});

export const batchGetValuesByDataFilterLive = implement(
  batchGetValuesByDataFilter,
  (input) =>
    byRoute({
      api: () =>
        service
          .send({
            account: input.account,
            body: given({
              dataFilters: input.data_filters.map(filterOf),
              dateTimeRenderOption: input.date_time_render_option,
              majorDimension: input.major_dimension,
              valueRenderOption: input.value_render_option,
            }),
            method: "POST",
            ...valuesMethod(input.spreadsheet_id, "batchGetByDataFilter"),
            reads: true,
          })
          .pipe(
            service.as(MatchedValueRanges),
            Effect.map((answer) =>
              (answer.valueRanges ?? []).map((each) => each.valueRange)
            )
          ),
      tools: () =>
        oneRange(input.data_filters).pipe(
          Effect.flatMap((range) => valuesByTools(input, range)),
          Effect.map((answer) => [answer])
        ),
    }).pipe(
      onItsWay(service, input.account),
      Effect.flatMap((answers) =>
        cappedAll(input.spreadsheet_id, answers, (ranges) => ({ ranges }))
      )
    )
);

export const batchUpdateValuesByDataFilterLive = implement(
  batchUpdateValuesByDataFilter,
  (input) =>
    service
      .send({
        account: input.account,
        body: {
          data: input.data.map((each) =>
            given({
              dataFilter: filterOf(each.data_filter),
              majorDimension: each.major_dimension,
              values: each.rows,
            })
          ),
          valueInputOption: input.value_input_option ?? "RAW",
        },
        method: "POST",
        ...valuesMethod(input.spreadsheet_id, "batchUpdateByDataFilter"),
      })
      .pipe(
        service.as(BatchUpdateValuesResponse),
        // Google names each range it wrote; a filter has no range of its own to fall back on.
        Effect.map((answer) => updatedAll(answer, [])),
        Effect.tap((done) =>
          noteWrite(input.spreadsheet_id, {
            ranges: input.data.length,
            updated: { cells: done.cells },
          })
        )
      )
);

export const batchClearValuesByDataFilterLive = implement(
  batchClearValuesByDataFilter,
  (input) =>
    service
      .send({
        account: input.account,
        body: { dataFilters: input.data_filters.map(filterOf) },
        method: "POST",
        ...valuesMethod(input.spreadsheet_id, "batchClearByDataFilter"),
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
