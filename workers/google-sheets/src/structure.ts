import { given } from "connect/service";
// The handlers that change a spreadsheet's structure: Google's batchUpdate requests as they are,
// the common tab changes as one request each, and a tab copied into another spreadsheet. The
// wide event gets ids, counts and request kinds, never a title.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  addTab,
  batchUpdateSpreadsheet,
  copyTab,
  deleteTab,
  renameTab,
} from "./contracts.ts";
import {
  BatchUpdateSpreadsheetResponse,
  SheetProperties,
  tabOf,
} from "./google-spreadsheet.ts";
import { SPREADSHEET } from "./google.ts";
import { service } from "./service.ts";

// The request kinds Google documents, for the wide event: a kind not among them is logged as
// "other", so a caller's own words never reach the event.
// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/request
const KINDS = new Set([
  "addBanding",
  "addChart",
  "addConditionalFormatRule",
  "addDataSource",
  "addDimensionGroup",
  "addFilterView",
  "addNamedRange",
  "addProtectedRange",
  "addSheet",
  "addSlicer",
  "addTable",
  "appendCells",
  "appendDimension",
  "autoFill",
  "autoResizeDimensions",
  "cancelDataSourceRefresh",
  "clearBasicFilter",
  "copyPaste",
  "createDeveloperMetadata",
  "cutPaste",
  "deleteBanding",
  "deleteConditionalFormatRule",
  "deleteDataSource",
  "deleteDeveloperMetadata",
  "deleteDimension",
  "deleteDimensionGroup",
  "deleteDuplicates",
  "deleteEmbeddedObject",
  "deleteFilterView",
  "deleteNamedRange",
  "deleteProtectedRange",
  "deleteRange",
  "deleteSheet",
  "deleteTable",
  "duplicateFilterView",
  "duplicateSheet",
  "findReplace",
  "insertDimension",
  "insertRange",
  "mergeCells",
  "moveDimension",
  "pasteData",
  "randomizeRange",
  "refreshDataSource",
  "repeatCell",
  "setBasicFilter",
  "setDataValidation",
  "sortRange",
  "textToColumns",
  "trimWhitespace",
  "unmergeCells",
  "updateBanding",
  "updateBorders",
  "updateCells",
  "updateChartSpec",
  "updateConditionalFormatRule",
  "updateDataSource",
  "updateDeveloperMetadata",
  "updateDimensionGroup",
  "updateDimensionProperties",
  "updateEmbeddedObjectBorder",
  "updateEmbeddedObjectPosition",
  "updateFilterView",
  "updateNamedRange",
  "updateProtectedRange",
  "updateSheetProperties",
  "updateSlicerSpec",
  "updateSpreadsheetProperties",
  "updateTable",
]);

/** Google's batchUpdate: the requests applied together or not at all, and one reply each. */
const batchUpdate = Effect.fn("google-sheets.batchUpdate")(
  function* batchUpdate(
    account: string | undefined,
    spreadsheet: string,
    requests: readonly object[]
  ) {
    const log = yield* EvlogLogger;
    log.set({
      requests: requests.flatMap((request) =>
        Object.keys(request).map((kind) => (KINDS.has(kind) ? kind : "other"))
      ),
      spreadsheet_id: spreadsheet,
    });
    return yield* service
      .send({
        account,
        body: { requests },
        method: "POST",
        params: { spreadsheetId: spreadsheet },
        path: `${SPREADSHEET}:batchUpdate`,
      })
      .pipe(service.as(BatchUpdateSpreadsheetResponse));
  }
);

export const batchUpdateSpreadsheetLive = implement(
  batchUpdateSpreadsheet,
  (input) =>
    batchUpdate(input.account, input.spreadsheet_id, input.requests).pipe(
      Effect.map((answer) => ({
        replies: answer.replies ?? [],
        spreadsheet_id: answer.spreadsheetId,
      }))
    )
);

// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/response#AddSheetResponse
const AddSheetReply = Schema.Struct({
  replies: Schema.Tuple([
    Schema.Struct({
      addSheet: Schema.Struct({ properties: SheetProperties }),
    }),
  ]),
});

export const addTabLive = implement(addTab, (input) =>
  batchUpdate(input.account, input.spreadsheet_id, [
    {
      addSheet: {
        properties: given({
          gridProperties:
            input.rows === undefined && input.columns === undefined
              ? undefined
              : given({ columnCount: input.columns, rowCount: input.rows }),
          index: input.index,
          title: input.title,
        }),
      },
    },
  ]).pipe(
    service.as(AddSheetReply),
    Effect.map(({ replies: [reply] }) => tabOf(reply.addSheet.properties))
  )
);

export const renameTabLive = implement(renameTab, (input) =>
  batchUpdate(input.account, input.spreadsheet_id, [
    {
      updateSheetProperties: {
        fields: "title",
        properties: { sheetId: input.sheet_id, title: input.title },
      },
    },
  ]).pipe(Effect.as({ sheet_id: input.sheet_id, title: input.title }))
);

export const deleteTabLive = implement(deleteTab, (input) =>
  batchUpdate(input.account, input.spreadsheet_id, [
    { deleteSheet: { sheetId: input.sheet_id } },
  ]).pipe(
    Effect.as({
      sheet_id: input.sheet_id,
      spreadsheet_id: input.spreadsheet_id,
    })
  )
);

export const copyTabLive = implement(copyTab, (input) =>
  Effect.gen(function* copy() {
    const log = yield* EvlogLogger;
    log.set({
      destination_spreadsheet_id: input.destination_spreadsheet_id,
      sheet_id: input.sheet_id,
      spreadsheet_id: input.spreadsheet_id,
    });
    // sheet_id is an integer, so it cannot change the path.
    const properties = yield* service
      .send({
        account: input.account,
        body: { destinationSpreadsheetId: input.destination_spreadsheet_id },
        method: "POST",
        params: {
          sheet_id: String(input.sheet_id),
          spreadsheetId: input.spreadsheet_id,
        },
        path: `${SPREADSHEET}/sheets/{sheet_id}:copyTo`,
      })
      .pipe(service.as(SheetProperties));
    return {
      destination_spreadsheet_id: input.destination_spreadsheet_id,
      tab: tabOf(properties),
    };
  })
);
