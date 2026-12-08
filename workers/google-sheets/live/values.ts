/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The fake's answers to spreadsheets.values.*: by A1 range in the path, and in batches by range
// or by data filter in the body.
import { Schema } from "effect";
import type { Answer } from "signalbox-connect/testing";

import { Cell as CellSchema } from "../src/contracts.ts";
import { a1, clear, resolve, select, valueRange, write } from "./book.ts";
import type { Book, Box, GoogleFilter } from "./book.ts";

const Rows = Schema.Array(Schema.Array(Schema.NullOr(CellSchema)));
const Count = Schema.optionalKey(Schema.Int);
const Filter = Schema.Struct({
  a1Range: Schema.optionalKey(Schema.String),
  developerMetadataLookup: Schema.optionalKey(
    Schema.Struct({
      metadataId: Count,
      metadataKey: Schema.optionalKey(Schema.String),
      metadataValue: Schema.optionalKey(Schema.String),
    })
  ),
  gridRange: Schema.optionalKey(
    Schema.Struct({
      endColumnIndex: Count,
      endRowIndex: Count,
      sheetId: Count,
      startColumnIndex: Count,
      startRowIndex: Count,
    })
  ),
});

/** What the worker sends in a values request's body, every field of every route in one. */
export const Body = Schema.Struct({
  data: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        dataFilter: Schema.optionalKey(Filter),
        majorDimension: Schema.optionalKey(Schema.String),
        range: Schema.optionalKey(Schema.String),
        values: Schema.optionalKey(Rows),
      })
    )
  ),
  dataFilters: Schema.optionalKey(Schema.Array(Filter)),
  majorDimension: Schema.optionalKey(Schema.String),
  ranges: Schema.optionalKey(Schema.Array(Schema.String)),
  valueRenderOption: Schema.optionalKey(Schema.String),
  values: Schema.optionalKey(Rows),
});
export type Body = typeof Body.Type;

export interface Asked {
  readonly id: string;
  readonly sheet: Book;
  readonly body: Body;
  readonly query: Readonly<Record<string, string>>;
}

export const ok = (body: unknown): Answer => ({ body, status: 200 });
export const error = (status: number, message: string): Answer => ({
  body: { error: { code: status, message } },
  status,
});
export const unparsable = (what: string): Answer => ({
  body: { error: { code: 400, message: `Unable to parse range: ${what}` } },
  status: 400,
});

/** Each filter's boxes, or the answer for the first filter Google could not read. */
const boxesOf = (sheet: Book, filters: readonly GoogleFilter[]) => {
  const boxes: { filter: GoogleFilter; box: Box }[] = [];
  for (const filter of filters) {
    const found = select(sheet, filter);
    if (found === undefined) {
      return unparsable(JSON.stringify(filter));
    }
    boxes.push(...found.map((box) => ({ box, filter })));
  }
  return boxes;
};

const batchGet = ({ body, id, sheet }: Asked) => {
  const boxes = boxesOf(sheet, body.dataFilters ?? []);
  if (!Array.isArray(boxes)) {
    return boxes;
  }
  return ok({
    spreadsheetId: id,
    valueRanges: boxes.map(({ box, filter }) => ({
      dataFilters: [filter],
      valueRange: valueRange(
        box,
        body.majorDimension ?? "ROWS",
        body.valueRenderOption ?? "FORMATTED_VALUE"
      ),
    })),
  });
};

const totals = (id: string, responses: readonly ReturnType<typeof write>[]) => {
  const total = (field: "updatedCells" | "updatedColumns" | "updatedRows") =>
    responses.reduce((sum, each) => sum + each[field], 0);
  return ok({
    responses: responses.map((each) => ({ spreadsheetId: id, ...each })),
    spreadsheetId: id,
    totalUpdatedCells: total("updatedCells"),
    totalUpdatedColumns: total("updatedColumns"),
    totalUpdatedRows: total("updatedRows"),
    totalUpdatedSheets: new Set(
      responses.map((each) => each.updatedRange.split("!")[0])
    ).size,
  });
};

const batchUpdate = ({ body, id, sheet }: Asked, byFilter: boolean) => {
  const responses = [];
  for (const each of body.data ?? []) {
    const found = byFilter
      ? select(sheet, each.dataFilter ?? {})?.[0]
      : resolve(sheet, each.range ?? "");
    if (found === undefined) {
      return unparsable(each.range ?? JSON.stringify(each.dataFilter));
    }
    responses.push(
      write(found, each.values ?? [], each.majorDimension ?? "ROWS")
    );
  }
  return totals(id, responses);
};

const batchClear = ({ body, id, sheet }: Asked, byFilter: boolean) => {
  const boxes = byFilter
    ? boxesOf(sheet, body.dataFilters ?? [])
    : boxesOf(
        sheet,
        (body.ranges ?? []).map((range) => ({ a1Range: range }))
      );
  if (!Array.isArray(boxes)) {
    return boxes;
  }
  return ok({
    clearedRanges: boxes.map(({ box }) => clear(box)),
    spreadsheetId: id,
  });
};

/** POST .../values:<method>. */
export const onValues = (asked: Asked, method: string): Answer | undefined => {
  if (method === "batchGetByDataFilter") {
    return batchGet(asked);
  }
  if (method === "batchUpdate" || method === "batchUpdateByDataFilter") {
    return batchUpdate(asked, method === "batchUpdateByDataFilter");
  }
  return method === "batchClear" || method === "batchClearByDataFilter"
    ? batchClear(asked, method === "batchClearByDataFilter")
    : undefined;
};

// The table: from the range's first row down to the last row with a value.
const append = ({ body, id }: Asked, found: Box) => {
  let last = found.r1 - 1;
  for (const [row, line] of found.tab.cells.entries()) {
    if (row >= found.r1 && line.some((cell) => cell !== "")) {
      last = row;
    }
  }
  const updates = write(
    { ...found, r1: last + 1 },
    body.values ?? [],
    body.majorDimension ?? "ROWS"
  );
  return ok({
    spreadsheetId: id,
    ...(last < found.r1 ? {} : { tableRange: a1({ ...found, r2: last }) }),
    updates: { spreadsheetId: id, ...updates },
  });
};

/** GET, PUT or POST .../values/<range>[:append|:clear]. */
export const onRange = (
  asked: Asked,
  method: string,
  range: string,
  action: string | undefined
): Answer | undefined => {
  const found = resolve(asked.sheet, range);
  if (found === undefined) {
    return unparsable(range);
  }
  const route = `${method} ${action ?? ""}`;
  if (route === "GET ") {
    return ok(
      valueRange(
        found,
        asked.query.majorDimension ?? "ROWS",
        asked.query.valueRenderOption ?? "FORMATTED_VALUE"
      )
    );
  }
  if (route === "PUT ") {
    return ok({
      spreadsheetId: asked.id,
      ...write(
        found,
        asked.body.values ?? [],
        asked.body.majorDimension ?? "ROWS"
      ),
    });
  }
  if (route === "POST append") {
    return append(asked, found);
  }
  return route === "POST clear"
    ? ok({ clearedRange: clear(found), spreadsheetId: asked.id })
    : undefined;
};
