import { given } from "connect/service";
// The handlers of google-sheets::spreadsheets::* but batch-update: what a spreadsheet is, the read that
// asks every account, the read by data filter, and making one. The wide event gets the
// spreadsheet's id and counts, never a title or a cell.
import { Effect } from "effect";
import { everyAccount } from "google-suite";
import { EvlogLogger, implement } from "iii-effect";

import { cappedAll } from "./answers.ts";
import { cap } from "./cells.ts";
import {
  createSpreadsheet,
  getSpreadsheet,
  getSpreadsheetByDataFilter,
  readSpreadsheet,
} from "./contracts.ts";
import { filterOf } from "./google-filters.ts";
import {
  aboutOf,
  GRID_FIELDS,
  SPREADSHEET_FIELDS,
  Spreadsheet,
  tabOf,
} from "./google-spreadsheet.ts";
import type { GridData } from "./google-spreadsheet.ts";
import { SPREADSHEET, ValueRange, VALUES } from "./google.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

const fetchSpreadsheet = (account: string | undefined, id: string) =>
  service
    .send({
      account,
      method: "GET",
      params: { spreadsheetId: id },
      path: SPREADSHEET,
      query: { fields: SPREADSHEET_FIELDS, includeGridData: false },
    })
    .pipe(service.as(Spreadsheet));

const tabsOf = (spreadsheet: Spreadsheet) =>
  (spreadsheet.sheets ?? []).map((each) => tabOf(each.properties));

const note = Effect.fn("google-sheets.note")(function* note(
  fields: Readonly<Record<string, unknown>>
) {
  const log = yield* EvlogLogger;
  log.set(fields);
});

export const getSpreadsheetLive = implement(
  getSpreadsheet,
  ({ account, spreadsheet_id }) =>
    fetchSpreadsheet(account, spreadsheet_id).pipe(
      Effect.map(aboutOf),
      Effect.tap((about) => note({ spreadsheet_id, tabs: about.tabs.length }))
    )
);

export const createSpreadsheetLive = implement(createSpreadsheet, (input) =>
  service
    .send({
      account: input.account,
      body: {
        properties: given({
          locale: input.locale,
          timeZone: input.time_zone,
          title: input.title,
        }),
        ...(input.tabs === undefined
          ? {}
          : { sheets: input.tabs.map((title) => ({ properties: { title } })) }),
      },
      method: "POST",
      path: "/v4/spreadsheets",
      query: { fields: SPREADSHEET_FIELDS },
    })
    .pipe(
      service.as(Spreadsheet),
      Effect.map(aboutOf),
      Effect.tap((about) =>
        note({ spreadsheet_id: about.spreadsheet_id, tabs: about.tabs.length })
      )
    )
);

/** A grid's formatted values, row by row, without the empty cells at the end of each row. */
const rowsOf = (grid: GridData) =>
  (grid.rowData ?? []).map((row) => {
    const cells = (row.values ?? []).map((cell) => cell.formattedValue ?? "");
    let end = cells.length;
    while (end > 0 && cells[end - 1] === "") {
      end -= 1;
    }
    return cells.slice(0, end);
  });

export const getSpreadsheetByDataFilterLive = implement(
  getSpreadsheetByDataFilter,
  (input) =>
    Effect.gen(function* byFilter() {
      const spreadsheet = yield* service
        .send({
          account: input.account,
          body: {
            dataFilters: input.data_filters.map(filterOf),
            includeGridData: true,
          },
          method: "POST",
          params: { spreadsheetId: input.spreadsheet_id },
          path: `${SPREADSHEET}:getByDataFilter`,
          query: { fields: GRID_FIELDS },
        })
        .pipe(service.as(Spreadsheet));
      const { maxCells } = yield* settings.get;
      let left = maxCells;
      let returned = 0;
      let total = 0;
      const grids = (spreadsheet.sheets ?? []).flatMap((sheet) =>
        (sheet.data ?? []).map((grid) => {
          const capped = cap(rowsOf(grid), left, returned === 0);
          left = Math.max(0, left - capped.cells);
          returned += capped.cells;
          total += capped.total;
          return {
            rows: capped.kept,
            sheet_id: sheet.properties.sheetId ?? 0,
            start_column: grid.startColumn ?? 0,
            start_row: grid.startRow ?? 0,
            truncated: capped.truncated,
          };
        })
      );
      yield* note({
        cells: {
          returned,
          total,
          truncated: grids.some((each) => each.truncated),
        },
        filters: input.data_filters.length,
        spreadsheet_id: input.spreadsheet_id,
      });
      return { ...aboutOf(spreadsheet), grids };
    })
);

// A spreadsheet's id is the same for every account, so the accounts are asked only whether they
// can open it, and its values are read once, as the first that can: a range Google cannot parse
// is then the caller's failure, never an account in `missed`.
export const readSpreadsheetLive = implement(readSpreadsheet, (input) =>
  Effect.gen(function* read() {
    const { missed, results } = yield* everyAccount(
      service.id,
      input.account,
      // The name asked with travels along: none when connect listed no account and the
      // default one answered.
      (account) =>
        fetchSpreadsheet(account, input.spreadsheet_id).pipe(
          Effect.map((spreadsheet) => ({ asked: account, spreadsheet }))
        )
    );
    const log = yield* EvlogLogger;
    log.set({ spreadsheet_id: input.spreadsheet_id });
    const [first] = results;
    if (first === undefined) {
      return { missed, spreadsheet: null };
    }
    const values =
      input.range === undefined
        ? null
        : yield* service
            .send({
              account: first.value.asked,
              method: "GET",
              params: {
                range: input.range,
                spreadsheetId: input.spreadsheet_id,
              },
              path: VALUES,
            })
            .pipe(
              service.as(ValueRange),
              Effect.flatMap((answer) =>
                cappedAll(input.spreadsheet_id, [answer])
              ),
              Effect.map(([one]) => one ?? null)
            );
    return {
      missed,
      spreadsheet: {
        account: first.account,
        accounts: results.map((each) => each.account),
        tabs: tabsOf(first.value.spreadsheet),
        title: first.value.spreadsheet.properties.title,
        values,
      },
    };
  })
);
