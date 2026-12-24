import { given, ServiceRefused } from "connect/service";
// The handlers that change a spreadsheet's structure: Google's batchUpdate requests as they are,
// the common tab changes as one request each, and a tab copied into another spreadsheet. The
// wide event gets ids, counts and request kinds, never a title.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { fetchSpreadsheet, theSpreadsheetNow, theTabNow } from "./as-read.ts";
import { asItIs, beforeOf, metadataNow, namedIn, withTabs } from "./before.ts";
import {
  addTab,
  batchUpdateSpreadsheet,
  copyAnyTab,
  copyTab,
  deleteTab,
  renameTab,
} from "./contracts.ts";
import type { GoogleRequest } from "./contracts/requests.ts";
import {
  aboutOf,
  BatchUpdateSpreadsheetResponse,
  SheetProperties,
  tabOf,
} from "./google-spreadsheet.ts";
import { SPREADSHEET } from "./google.ts";
import { protectedRanges } from "./protected-ranges.ts";
import { service } from "./service.ts";

/** Google's batchUpdate: the requests applied together or not at all, and one reply each. */
export const batchUpdate = Effect.fn("google-sheets.batchUpdate")(
  function* batchUpdate(
    account: string | undefined,
    spreadsheet: string,
    requests: readonly object[],
    /** What of the spreadsheet as it is afterwards the answer brings along, as a field mask. */
    along?: string
  ) {
    const log = yield* EvlogLogger;
    log.set({
      // The kinds this worker knows: a caller's own words never get here.
      requests: requests.flatMap((request) => Object.keys(request)),
      spreadsheet_id: spreadsheet,
    });
    return yield* service
      .send({
        account,
        body: given({
          includeSpreadsheetInResponse: along === undefined ? undefined : true,
          requests,
        }),
        method: "POST",
        params: { spreadsheetId: spreadsheet },
        path: `${SPREADSHEET}:batchUpdate`,
        query:
          along === undefined
            ? undefined
            : { fields: `replies,spreadsheetId,updatedSpreadsheet(${along})` },
      })
      .pipe(service.as(BatchUpdateSpreadsheetResponse));
  }
);

/**
 * Refuses when one of these tabs is a connected database's: it takes the connection along when it
 * goes, and whether the version history brings that back is not known.
 */
const withoutDatabase = (
  sheets: readonly { readonly properties: SheetProperties }[],
  sheetIds: readonly number[]
) =>
  sheets.some(
    ({ properties: { sheetId = 0, sheetType = "GRID" } }) =>
      sheetIds.includes(sheetId) &&
      sheetType !== "GRID" &&
      sheetType !== "OBJECT"
  )
    ? Effect.fail(
        new ServiceRefused({
          reason:
            "the tab is a connected database's, whose connection a person set up, and nothing was changed: change that tab in Google Sheets",
          service: service.service.name,
          status: 403,
        })
      )
    : Effect.void;

/** A protected range may be a named range or a table, and then moves with it. */
const movesAName = (request: typeof GoogleRequest.Type) =>
  [
    request.deleteNamedRange,
    request.deleteTable,
    request.updateNamedRange,
    request.updateTable,
  ].some((body) => body !== undefined);

const withoutProtection = Effect.fnUntraced(function* withoutProtection(
  account: string | undefined,
  spreadsheet: string
) {
  const ranges = yield* protectedRanges(account, spreadsheet);
  if (
    ranges.some(
      (range) => range.namedRangeId !== undefined || range.tableId !== undefined
    )
  ) {
    return yield* new ServiceRefused({
      reason:
        "a named range or a table of this spreadsheet is protected, so changing one may change who may edit cells, and nothing was changed: take that protection off with google-sheets::protected-ranges::change, which needs the person's approval, or change it in Google Sheets",
      service: service.service.name,
      status: 403,
    });
  }
  return yield* Effect.void;
});

export const batchUpdateSpreadsheetLive = implement(
  batchUpdateSpreadsheet,
  (input) =>
    Effect.gen(function* batchUpdateHandler() {
      const { account, requests, spreadsheet_id } = input;
      const names = namedIn(requests);
      const was = names.isLookedAt
        ? yield* asItIs(account, spreadsheet_id)
        : undefined;
      yield* withoutDatabase(was?.sheets ?? [], names.taken);
      if (requests.some(movesAName)) {
        yield* withoutProtection(account, spreadsheet_id);
      }
      const before = given({
        ...(was === undefined ? undefined : beforeOf(was, names)),
        developer_metadata: yield* metadataNow(
          account,
          spreadsheet_id,
          requests
        ),
      });
      const answer = yield* batchUpdate(account, spreadsheet_id, requests);
      return {
        before,
        replies: answer.replies ?? [],
        spreadsheet_id: answer.spreadsheetId,
      };
    })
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
  Effect.gen(function* rename() {
    const { tabs } = aboutOf(
      yield* fetchSpreadsheet(input.account, input.spreadsheet_id)
    );
    yield* batchUpdate(input.account, input.spreadsheet_id, [
      {
        updateSheetProperties: {
          fields: "title",
          properties: { sheetId: input.sheet_id, title: input.title },
        },
      },
    ]);
    return {
      before: {
        title:
          tabs.find((tab) => tab.sheet_id === input.sheet_id)?.title ?? null,
      },
      sheet_id: input.sheet_id,
      title: input.title,
    };
  })
);

export const deleteTabLive = implement(deleteTab, (input) =>
  Effect.gen(function* remove() {
    const { sheet_id, spreadsheet_id } = input;
    const was = yield* asItIs(input.account, spreadsheet_id);
    yield* withoutDatabase(was.sheets ?? [], [sheet_id]);
    yield* batchUpdate(input.account, spreadsheet_id, [
      { deleteSheet: { sheetId: sheet_id } },
    ]);
    return { before: withTabs(was, [sheet_id]), sheet_id, spreadsheet_id };
  })
);

const copyTo = Effect.fnUntraced(function* copyTo(input: {
  readonly account?: string;
  readonly destination: string;
  readonly sheet_id: number;
  readonly spreadsheet_id: string;
}) {
  const log = yield* EvlogLogger;
  log.set({
    destination_spreadsheet_id: input.destination,
    sheet_id: input.sheet_id,
    spreadsheet_id: input.spreadsheet_id,
  });
  // sheet_id is an integer, so it cannot change the path.
  const properties = yield* service
    .send({
      account: input.account,
      body: { destinationSpreadsheetId: input.destination },
      method: "POST",
      params: {
        sheet_id: String(input.sheet_id),
        spreadsheetId: input.spreadsheet_id,
      },
      path: `${SPREADSHEET}/sheets/{sheet_id}:copyTo`,
    })
    .pipe(service.as(SheetProperties));
  return {
    destination_spreadsheet_id: input.destination,
    tab: tabOf(properties),
  };
});

export const copyTabLive = implement(copyTab, (input) =>
  Effect.gen(function* copy() {
    const { sheet_id, spreadsheet_id } = input;
    const { sheets = [] } = yield* fetchSpreadsheet(
      input.account,
      spreadsheet_id
    );
    yield* withoutDatabase(sheets, [sheet_id]);
    return yield* copyTo({ ...input, destination: spreadsheet_id });
  })
);

export const copyAnyTabLive = implement(copyAnyTab, (input) =>
  Effect.gen(function* copyAny() {
    yield* requirePersonApproval(copyAnyTab);
    const { account, sheet_id, spreadsheet_id } = input;
    const destination = input.destination_spreadsheet_id;
    const { tabs } = yield* theSpreadsheetNow(
      account,
      spreadsheet_id,
      input.spreadsheet_title
    );
    yield* theTabNow(tabs, sheet_id, input.tab_title);
    yield* theSpreadsheetNow(account, destination, input.destination_title);
    return yield* copyTo({ ...input, destination });
  })
);
