/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Google Sheets in memory, per account, for the local proof with google-suite's stand-in:
//   node packages/google-suite/live/stand-in.ts workers/google-sheets/live/fake.ts
// It answers the requests this worker sends, in the shapes Google documents, enough to exercise
// every function: `personal` and `work` each have a spreadsheet of their own, and both can open
// `shared-sheet`. The spreadsheet resource is answered here; values are in values.ts and the
// cells, ranges and filters in book.ts.
import type { Answer, Sent } from "connect/testing";
import { Option, Schema } from "effect";

import type { Fake } from "../../../packages/google-suite/live/fake.ts";
import { book, cellsOf, lookup, resolve, select, shown, tab } from "./book.ts";
import type { Book, Metadata } from "./book.ts";
import { accounts } from "./seed.ts";
import { metadataOf, propertiesOf } from "./shapes.ts";
import { batchUpdate } from "./structure.ts";
import { Body, error, ok, onRange, onValues, unparsable } from "./values.ts";
import type { Asked } from "./values.ts";

const spreadsheetOf = (
  id: string,
  sheet: Book,
  data = false,
  asked?: Asked
) => ({
  namedRanges: Object.entries(sheet.named).map(([name, each], index) => ({
    name,
    namedRangeId: `nr${index}`,
    range: each.sheetId === 0 ? {} : { sheetId: each.sheetId },
  })),
  properties: {
    locale: sheet.locale,
    timeZone: sheet.timeZone,
    title: sheet.title,
  },
  // Asked by data filter, Google answers only the tabs the filters touch.
  sheets: sheet.tabs.flatMap((each, index) => {
    const touched = (asked?.body.dataFilters ?? []).flatMap((filter) =>
      (select(sheet, filter) ?? []).filter((box) => box.tab === each)
    );
    return data && touched.length === 0
      ? []
      : [
          {
            properties: propertiesOf(each, index),
            ...(data && asked !== undefined
              ? {
                  data: touched.map((box) => ({
                    rowData: cellsOf(box).map((row) => ({
                      values: row.map((cell) => ({
                        formattedValue: String(cell),
                      })),
                    })),
                    ...(box.c1 === 0 ? {} : { startColumn: box.c1 }),
                    ...(box.r1 === 0 ? {} : { startRow: box.r1 }),
                  })),
                }
              : {}),
          },
        ];
  }),
  spreadsheetId: id,
  spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${id}/edit`,
});

// spreadsheets.get with one range and its grid data: the range's tab, its cells as shown.
const gridOf = (sheet: Book, range: string) => {
  const box = resolve(sheet, range);
  if (box === undefined) {
    return unparsable(range);
  }
  return ok({
    sheets: [
      {
        data: [
          {
            rowData: cellsOf(box, "UNFORMATTED_VALUE").map((row) => ({
              values: row.map((cell) =>
                cell === ""
                  ? {}
                  : {
                      formattedValue: shown(cell),
                      userEnteredValue:
                        typeof cell === "string" && cell.startsWith("=")
                          ? { formulaValue: cell }
                          : {},
                    }
              ),
            })),
            ...(box.c1 === 0 ? {} : { startColumn: box.c1 }),
            ...(box.r1 === 0 ? {} : { startRow: box.r1 }),
          },
        ],
        properties: {
          title: box.tab.title,
          ...(box.tab.sheetId === 0 ? {} : { sheetId: box.tab.sheetId }),
        },
      },
    ],
  });
};

/** An id the Drive fake gives what google-drive::files::create makes, which then opens here. */
const MADE_IN_DRIVE = /^1New\d+$/u;

/** The account's spreadsheet of that id; one Drive just made is blank, with the one tab Google gives it. */
const opened = (account: string, id: string) => {
  const books = accounts[account] ?? {};
  accounts[account] = books;
  if (MADE_IN_DRIVE.test(id) && books[id] === undefined) {
    books[id] = {
      ...book("Untitled spreadsheet", [["Sheet1", []]]),
      named: {},
    };
  }
  return books[id];
};

const PATH =
  /^\/v4\/spreadsheets(?:\/(?<id>[^/:]+)(?::(?<action>batchUpdate|getByDataFilter)|\/sheets\/(?<sheet>\d+):copyTo|\/developerMetadata(?:\/(?<metadata>\d+)|:(?<search>search))|\/values(?::(?<method>\w+)|\/(?<range>[^/]+?)(?::(?<rangeAction>append|clear))?))?)?$/u;

const wantsSpreadsheet = Schema.is(
  Schema.Struct({ includeSpreadsheetInResponse: Schema.Literal(true) })
);

const answer = (
  sent: Sent & { readonly account: string }
): Answer | undefined => {
  const route = PATH.exec(sent.path)?.groups;
  if (route?.id === undefined) {
    return undefined;
  }
  const id = decodeURIComponent(route.id);
  const sheet = opened(sent.account, id);
  if (sheet === undefined) {
    return error(404, "Requested entity was not found.");
  }
  const asked: Asked = {
    body: Option.getOrElse(
      Schema.decodeUnknownOption(Body)(sent.body),
      () => ({})
    ),
    id,
    query: sent.query ?? {},
    sheet,
  };
  if (route.range !== undefined) {
    return onRange(
      asked,
      sent.method,
      decodeURIComponent(route.range),
      route.rangeAction
    );
  }
  if (route.method !== undefined) {
    return onValues(asked, route.method);
  }
  if (route.action === "batchUpdate") {
    const updated = batchUpdate(sent, id, sheet);
    return updated.status === 200 && wantsSpreadsheet(sent.body)
      ? ok({
          ...Schema.decodeUnknownSync(
            Schema.Record(Schema.String, Schema.Unknown)
          )(updated.body),
          updatedSpreadsheet: spreadsheetOf(id, sheet),
        })
      : updated;
  }
  if (route.action === "getByDataFilter") {
    return ok(spreadsheetOf(id, sheet, true, asked));
  }
  if (route.sheet !== undefined) {
    return copyTo(sent, sheet, Number(route.sheet));
  }
  if (route.metadata !== undefined) {
    const found = sheet.metadata.find(
      (each) => each.metadataId === Number(route.metadata)
    );
    return found === undefined
      ? error(404, "No metadata with that id.")
      : ok(metadataOf(found));
  }
  if (route.search !== undefined) {
    return search(asked);
  }
  if (sent.method !== "GET") {
    return undefined;
  }
  return asked.query.ranges === undefined ||
    asked.query.includeGridData !== "true"
    ? ok(spreadsheetOf(id, sheet))
    : gridOf(sheet, asked.query.ranges);
};

const copyTo = (
  sent: Sent & { readonly account: string },
  sheet: Book,
  sheetId: number
) => {
  const source = sheet.tabs.find((each) => each.sheetId === sheetId);
  const destination = Schema.decodeUnknownOption(
    Schema.Struct({ destinationSpreadsheetId: Schema.String })
  )(sent.body).pipe(
    Option.flatMap(({ destinationSpreadsheetId }) =>
      Option.fromNullishOr(accounts[sent.account]?.[destinationSpreadsheetId])
    )
  );
  if (source === undefined || Option.isNone(destination)) {
    return error(404, "Requested entity was not found.");
  }
  const target = destination.value;
  const copied = tab(
    Math.max(0, ...target.tabs.map((each) => each.sheetId)) + 1,
    `Copy of ${source.title}`,
    source.cells.map((row) => [...row])
  );
  target.tabs.push(copied);
  return ok(propertiesOf(copied, target.tabs.length - 1));
};

// By lookup the entries it matches; by range the entries on rows, columns and tabs it overlaps.
const search = ({ body, sheet }: Asked) => {
  const found = new Map<number, Metadata>();
  for (const filter of body.dataFilters ?? []) {
    if (filter.developerMetadataLookup !== undefined) {
      for (const entry of lookup(sheet, filter.developerMetadataLookup)) {
        found.set(entry.metadataId, entry);
      }
      continue;
    }
    const boxes = select(sheet, filter);
    if (boxes === undefined) {
      return unparsable(JSON.stringify(filter));
    }
    for (const entry of sheet.metadata) {
      const hit = boxes.some(
        (box) =>
          box.tab.sheetId === entry.sheetId &&
          (entry.dimension === undefined ||
            (entry.dimension === "ROWS"
              ? box.r1 <= (entry.index ?? 0) && (entry.index ?? 0) <= box.r2
              : box.c1 <= (entry.index ?? 0) && (entry.index ?? 0) <= box.c2))
      );
      if (hit) {
        found.set(entry.metadataId, entry);
      }
    }
  }
  return ok({
    matchedDeveloperMetadata: [...found.values()].map((entry) => ({
      developerMetadata: metadataOf(entry),
    })),
  });
};

const fake: Fake = { answer, service: "google-sheets" };
export default fake;
