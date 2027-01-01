import { given, ServiceRefused, UnexpectedAnswer } from "connect/service";
import { byRoute, onItsWay, Route } from "connect/tools";
// The handlers of google-sheets::spreadsheets::* but batch-update: what a spreadsheet is, the read that
// asks every account, the read by data filter, and making one. The wide event gets the
// spreadsheet's id and counts, never a title or a cell.
import { Effect, Schema } from "effect";
import { createFile } from "google-drive/contracts";
import { accountOn, everyAccount } from "google-suite";
import { EvlogLogger, implement } from "iii-effect";

import { cappedAll } from "./answers.ts";
import { fetchSpreadsheet } from "./as-read.ts";
import { cap } from "./cells.ts";
import {
  createSpreadsheet,
  getSpreadsheet,
  getSpreadsheetByDataFilter,
  readSpreadsheet,
} from "./contracts.ts";
import { drive } from "./drive.ts";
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
import { readPart } from "./read-part.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { aboutByTools, gridByTools, oneRange, valuesByTools } from "./tools.ts";

const tabsOf = (spreadsheet: Spreadsheet) =>
  (spreadsheet.sheets ?? []).map((each) => tabOf(each.properties));

const note = Effect.fn("google-sheets.note")(function* note(
  fields: Readonly<Record<string, unknown>>
) {
  const log = yield* EvlogLogger;
  log.set(fields);
});

const readAbout = (account: string | undefined, id: string) =>
  byRoute({
    api: () => fetchSpreadsheet(account, id),
    tools: () => aboutByTools(account, id),
  });

export const getSpreadsheetLive = implement(
  getSpreadsheet,
  ({ account, spreadsheet_id }) =>
    readAbout(account, spreadsheet_id).pipe(
      onItsWay(service, account),
      Effect.map(aboutOf),
      Effect.tap((about) => note({ spreadsheet_id, tabs: about.tabs.length }))
    )
);

// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/batchUpdate#response-body
const SetUp = Schema.Struct({ updatedSpreadsheet: Spreadsheet });

/** What makes the blank spreadsheet Drive made the one asked for. */
const setUpRequests = (
  blank: Spreadsheet,
  input: typeof createSpreadsheet.input.Type
) => {
  const properties = given({
    locale: input.locale,
    timeZone: input.time_zone,
  });
  // Drive names the first tab in the account's language.
  const [first = "Sheet1", ...more] = input.tabs ?? [];
  const [there] = tabsOf(blank);
  const added = there === undefined ? [first, ...more] : more;
  return [
    ...(Object.keys(properties).length === 0
      ? []
      : [
          {
            updateSpreadsheetProperties: {
              fields: Object.keys(properties).join(","),
              properties,
            },
          },
        ]),
    ...(there === undefined || there.title === first
      ? []
      : [
          {
            updateSheetProperties: {
              fields: "title",
              properties: { sheetId: there.sheet_id, title: first },
            },
          },
        ]),
    ...added.map((title) => ({ addSheet: { properties: { title } } })),
  ];
};

const setUp = (
  account: string,
  id: string,
  input: typeof createSpreadsheet.input.Type
) =>
  Effect.gen(function* setUpSpreadsheet() {
    const blank = yield* fetchSpreadsheet(account, id);
    const requests = setUpRequests(blank, input);
    if (requests.length === 0) {
      return blank;
    }
    const { updatedSpreadsheet } = yield* service
      .send({
        account,
        body: { includeSpreadsheetInResponse: true, requests },
        method: "POST",
        params: { spreadsheetId: id },
        path: `${SPREADSHEET}:batchUpdate`,
        query: { fields: `updatedSpreadsheet(${SPREADSHEET_FIELDS})` },
      })
      .pipe(service.as(SetUp));
    return updatedSpreadsheet;
  });

/**
 * Made through Drive: spreadsheets.create cannot skip an organisation's default of opening new
 * files to everyone in it, and whatever is written into the spreadsheet later would be open to them
 * too.
 */
export const createSpreadsheetLive = implement(createSpreadsheet, (input) =>
  Effect.gen(function* create() {
    const account = yield* accountOn(
      service,
      input.account,
      "/v4/spreadsheets/none"
    );
    const { id } = yield* drive(createFile, {
      account,
      name: input.title,
      type: "spreadsheet",
    });
    yield* note({ spreadsheet_id: id });
    const about = yield* setUp(account, id, input).pipe(
      Effect.map(aboutOf),
      Effect.tapError(({ _tag }) => note({ after_making: _tag })),
      // The file was made all the same: say which, so it is not made twice.
      Effect.mapError(
        (error) =>
          new UnexpectedAnswer({
            reason: `the spreadsheet was made (${id}), but ${
              error instanceof ServiceRefused && error.status === 400
                ? "Google refused the tabs, locale or time zone given (HTTP 400)"
                : "its tabs, locale or time zone could not be read or set"
            }; go on with it instead of making another`,
            service: service.service.name,
          })
      )
    );
    yield* note({ tabs: about.tabs.length });
    return about;
  })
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
      const spreadsheet = yield* byRoute({
        api: () =>
          service
            .send({
              account: input.account,
              body: {
                dataFilters: input.data_filters.map(filterOf),
                includeGridData: true,
              },
              method: "POST",
              params: { spreadsheetId: input.spreadsheet_id },
              path: `${SPREADSHEET}:getByDataFilter`,
              reads: true,
              query: { fields: GRID_FIELDS },
            })
            .pipe(service.as(Spreadsheet)),
        tools: () =>
          oneRange(input.data_filters).pipe(
            Effect.flatMap((range) =>
              gridByTools(input.account, input.spreadsheet_id, range)
            )
          ),
      }).pipe(onItsWay(service, input.account));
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
        filters: input.data_filters.length,
        spreadsheet_id: input.spreadsheet_id,
      });
      const about = aboutOf(spreadsheet);
      return yield* readPart(
        grids,
        total,
        (grid, lines) => ({
          ...grid,
          rows: grid.rows.slice(0, lines),
          truncated: true,
        }),
        (kept) => ({ ...about, grids: kept })
      );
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
      // Keep this account's choice for the value read after the other accounts answer.
      (account) =>
        Effect.gen(function* open() {
          const spreadsheet = yield* readAbout(account, input.spreadsheet_id);
          return { asked: account, route: yield* Route, spreadsheet };
        }).pipe(onItsWay(service, account))
    );
    const log = yield* EvlogLogger;
    log.set({ spreadsheet_id: input.spreadsheet_id });
    const [first] = results;
    if (first === undefined) {
      return { missed, spreadsheet: null };
    }
    const { asked, route, spreadsheet } = first.value;
    const about = {
      account: first.account,
      accounts: results.map((each) => each.account),
      tabs: tabsOf(spreadsheet),
      title: spreadsheet.properties.title,
    };
    const { range, spreadsheet_id } = input;
    if (range === undefined) {
      return { missed, spreadsheet: { ...about, values: null } };
    }
    const answer = yield* byRoute({
      api: () =>
        service
          .send({
            account: asked,
            method: "GET",
            params: { range, spreadsheetId: spreadsheet_id },
            path: VALUES,
          })
          .pipe(service.as(ValueRange)),
      tools: () =>
        valuesByTools(
          { spreadsheet_id, ...(asked !== undefined && { account: asked }) },
          range
        ),
    }).pipe(Effect.provideService(Route, route));
    return yield* cappedAll(spreadsheet_id, [answer], ([values]) => ({
      missed,
      spreadsheet: { ...about, values: values ?? null },
    }));
  })
);
