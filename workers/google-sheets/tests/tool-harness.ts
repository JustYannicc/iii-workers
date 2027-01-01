import { getAccount, listAccounts, request } from "connect/contracts";
import { asSent, toolReply, toolStandIn } from "connect/testing";
import type { Sent, ToolReply, ToolSent } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { sheetsTools } from "google-suite/testing/tools";
import { implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { sheetsTools as tools } from "../src/tools.ts";
import { functions, ID } from "./harness.ts";

export const BOOK = { account: "work", spreadsheet_id: ID };
export const RANGE = "Plan!B2:C5";
export const OTHER = "Plan!D2:D3";
export const READ = { ...BOOK, range: RANGE };
export const FILTER = { ...BOOK, data_filters: [{ a1_range: RANGE }] };
export const BATCH = { ...BOOK, ranges: [RANGE, OTHER, RANGE] };

export const content = {
  namedRanges: [{ name: "Total", namedRangeId: "nr", range: { sheetId: 2 } }],
  properties: { title: "Budget", locale: "en_US", timeZone: "Europe/London" },
  sheets: [
    {
      charts: [{ chartId: 4 }],
      properties: {
        sheetId: 2,
        title: "Plan",
        gridProperties: { rowCount: 50, columnCount: 10 },
      },
      data: [
        {
          startColumn: 1,
          startRow: 1,
          rowData: [
            {
              values: [
                {
                  formattedValue: "3",
                  note: "Private note",
                  userEnteredValue: { formulaValue: "=1+2" },
                },
                { formattedValue: "x" },
              ],
            },
            { values: [{ formattedValue: "4" }] },
          ],
        },
      ],
    },
  ],
  spreadsheetId: ID,
};

export const values = (range: string) => ({
  range,
  values: range === OTHER ? [["5"]] : [["3", "x"], ["4"]],
});

export const answer = ({ tool, arguments: args }: ToolSent): ToolReply =>
  tool === "get_values"
    ? toolReply.answers(values(String(args.range)))
    : toolReply.answers({ content });

const byA1 = Schema.decodeUnknownSync(
  Schema.Struct({
    dataFilters: Schema.Array(Schema.Struct({ a1Range: Schema.String })),
  })
);

export const api = ({ body, path }: Sent) => {
  if (path.endsWith("values:batchGetByDataFilter")) {
    const ranges = byA1(body).dataFilters.map((filter) => filter.a1Range);
    return {
      status: 200,
      body: {
        valueRanges: [...new Set(ranges)].toReversed().map((range) => ({
          dataFilters: [{ a1Range: range }],
          valueRange: values(range),
        })),
      },
    };
  }
  return {
    status: 200,
    body: path.includes("/values/") ? values(RANGE) : content,
  };
};

const account = (name: string) => ({
  account: name,
  connected_at: "2026-12-01T00:00:00.000Z",
  default: name === "work",
  identity: { id: name, name: `${name}@example.com` },
  labels: [],
  scopes: [],
  service: "google",
  services: ["google-sheets"],
  sign_in_url: "https://example.com/connect/start",
  status: "connected" as const,
});

const world = (
  door: ReturnType<typeof toolStandIn>["door"],
  names = ["work"],
  maxCells?: number
) => {
  const looked: string[] = [];
  const events: WideEvent[] = [];
  const accounts = serve(
    implement(getAccount, ({ account: name = "work" }) =>
      Effect.sync(() => {
        looked.push(name);
        return {
          ...account(name),
          ...(name === "work" && { agents_use: "tools" as const }),
        };
      })
    ),
    implement(listAccounts, () =>
      Effect.succeed({ accounts: names.map(account) })
    )
  );
  const layer = Layer.mergeAll(door, accounts, functions(maxCells)).pipe(
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  return {
    events,
    looked,
    run: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(
        Effect.result(effect).pipe(Effect.provide(layer))
      ),
  };
};

export const steps = { answer, published: sheetsTools, tools, world };

export const byTools = (
  reply = answer,
  names?: string[],
  maxCells?: number
) => {
  const stand = toolStandIn({ answer: reply, published: sheetsTools, tools });
  const toApi: Sent[] = [];
  const rest = serve(
    implement(request, (input) =>
      Effect.sync(() => {
        const sent = asSent(input);
        toApi.push(sent);
        return { account: input.account ?? "work", ...api(sent) };
      })
    )
  );
  return {
    ...stand,
    ...world(Layer.mergeAll(stand.door, rest), names, maxCells),
    toApi,
  };
};

const ABOUT = [
  "spreadsheetId",
  "spreadsheetUrl",
  "properties.title",
  "properties.locale",
  "properties.timeZone",
  "sheets.properties.sheetId",
  "sheets.properties.title",
  "sheets.properties.index",
  "sheets.properties.sheetType",
  "sheets.properties.hidden",
  "sheets.properties.gridProperties.rowCount",
  "sheets.properties.gridProperties.columnCount",
  "namedRanges.namedRangeId",
  "namedRanges.name",
  "namedRanges.range.sheetId",
];

const sheet = (fields: string[], withGrid = false) => ({
  account: "work",
  tool: "get_spreadsheet",
  arguments: {
    fields,
    includeGridData: withGrid,
    ...(withGrid && { ranges: [RANGE] }),
    spreadsheetId: ID,
  },
});
export const cells = sheet(
  [
    "sheets.properties.sheetId",
    "sheets.properties.title",
    "sheets.data.startRow",
    "sheets.data.startColumn",
    "sheets.data.rowData.values.formattedValue",
    "sheets.data.rowData.values.userEnteredValue.formulaValue",
    "sheets.data.rowData.values.note",
    "sheets.data.rowData.values.hyperlink",
    "sheets.data.rowData.values.userEnteredFormat",
    "sheets.data.rowData.values.dataValidation",
    "sheets.data.rowData.values.chipRuns",
  ],
  true
);
export const structure = sheet([
  "spreadsheetId",
  "properties",
  "namedRanges",
  "dataSources",
  "dataSourceSchedules",
  "developerMetadata",
  "sheets.properties",
  "sheets.merges",
  "sheets.conditionalFormats",
  "sheets.filterViews",
  "sheets.protectedRanges",
  "sheets.basicFilter",
  "sheets.charts",
  "sheets.bandedRanges",
  "sheets.developerMetadata",
  "sheets.rowGroups",
  "sheets.columnGroups",
  "sheets.slicers",
  "sheets.tables",
]);
export const grid = sheet(
  [
    ...ABOUT,
    "sheets.data.startRow",
    "sheets.data.startColumn",
    "sheets.data.rowData.values.formattedValue",
  ],
  true
);
export const rangeCall = (range: string) => ({
  account: "work",
  arguments: { range, spreadsheetId: ID },
  tool: "get_values",
});

export const about = sheet(ABOUT);
