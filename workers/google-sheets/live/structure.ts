/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The fake's answer to spreadsheets.batchUpdate: the requests it carries out (adding, renaming
// and deleting tabs, and making developer metadata), all or none; any other kind is accepted
// with an empty reply.
import type { Sent } from "connect/testing";
import { Option, Schema } from "effect";

import { tab } from "./book.ts";
import type { Book, Metadata } from "./book.ts";
import { metadataOf, propertiesOf } from "./shapes.ts";
import { error, ok } from "./values.ts";

const Count = Schema.optionalKey(Schema.Int);
const Request = Schema.Struct({
  addSheet: Schema.optionalKey(
    Schema.Struct({
      properties: Schema.Struct({
        gridProperties: Schema.optionalKey(
          Schema.Struct({ columnCount: Count, rowCount: Count })
        ),
        index: Count,
        title: Schema.String,
      }),
    })
  ),
  createDeveloperMetadata: Schema.optionalKey(
    Schema.Struct({
      developerMetadata: Schema.Struct({
        location: Schema.Struct({
          dimensionRange: Schema.optionalKey(
            Schema.Struct({
              dimension: Schema.Literals(["ROWS", "COLUMNS"]),
              sheetId: Count,
              startIndex: Count,
            })
          ),
          sheetId: Count,
        }),
        metadataKey: Schema.String,
        metadataValue: Schema.optionalKey(Schema.String),
        visibility: Schema.String,
      }),
    })
  ),
  deleteSheet: Schema.optionalKey(Schema.Struct({ sheetId: Count })),
  updateSheetProperties: Schema.optionalKey(
    Schema.Struct({
      properties: Schema.Struct({ sheetId: Count, title: Schema.String }),
    })
  ),
  updateSpreadsheetProperties: Schema.optionalKey(
    Schema.Struct({
      properties: Schema.Struct({
        locale: Schema.optionalKey(Schema.String),
        timeZone: Schema.optionalKey(Schema.String),
      }),
    })
  ),
});
const Requests = Schema.Struct({ requests: Schema.Array(Request) });

const apply = (sheet: Book, request: typeof Request.Type) => {
  if (request.updateSpreadsheetProperties !== undefined) {
    Object.assign(sheet, request.updateSpreadsheetProperties.properties);
    return {};
  }
  if (request.addSheet !== undefined) {
    const { properties } = request.addSheet;
    const added = tab(
      Math.max(0, ...sheet.tabs.map((each) => each.sheetId)) + 1,
      properties.title
    );
    added.rows = properties.gridProperties?.rowCount ?? added.rows;
    added.columns = properties.gridProperties?.columnCount ?? added.columns;
    const index = Math.min(
      properties.index ?? sheet.tabs.length,
      sheet.tabs.length
    );
    sheet.tabs.splice(index, 0, added);
    return { addSheet: { properties: propertiesOf(added, index) } };
  }
  if (request.deleteSheet !== undefined) {
    const at = sheet.tabs.findIndex(
      (each) => each.sheetId === (request.deleteSheet?.sheetId ?? 0)
    );
    sheet.tabs.splice(at, 1);
    return {};
  }
  if (request.updateSheetProperties !== undefined) {
    const { properties } = request.updateSheetProperties;
    const found = sheet.tabs.find(
      (each) => each.sheetId === (properties.sheetId ?? 0)
    );
    if (found !== undefined) {
      found.title = properties.title;
    }
    return {};
  }
  if (request.createDeveloperMetadata !== undefined) {
    const given = request.createDeveloperMetadata.developerMetadata;
    const range = given.location.dimensionRange;
    const entry: Metadata = {
      metadataId:
        Math.max(0, ...sheet.metadata.map((each) => each.metadataId)) + 1,
      metadataKey: given.metadataKey,
      ...(given.metadataValue === undefined
        ? {}
        : { metadataValue: given.metadataValue }),
      visibility: given.visibility,
      ...(range === undefined
        ? { sheetId: given.location.sheetId ?? 0 }
        : {
            dimension: range.dimension,
            index: range.startIndex ?? 0,
            sheetId: range.sheetId ?? 0,
          }),
    };
    sheet.metadata.push(entry);
    return {
      createDeveloperMetadata: { developerMetadata: metadataOf(entry) },
    };
  }
  return {};
};

export const batchUpdate = (sent: Sent, id: string, sheet: Book) => {
  const decoded = Schema.decodeUnknownOption(Requests)(sent.body);
  if (Option.isNone(decoded)) {
    return error(400, "Invalid requests.");
  }
  // Google applies all or none: check what can fail before changing anything.
  for (const request of decoded.value.requests) {
    const sheetId =
      request.deleteSheet?.sheetId ??
      request.updateSheetProperties?.properties.sheetId;
    const named = request.deleteSheet ?? request.updateSheetProperties;
    if (
      named !== undefined &&
      !sheet.tabs.some((each) => each.sheetId === (sheetId ?? 0))
    ) {
      return error(400, `No grid with id: ${sheetId ?? 0}`);
    }
  }
  return ok({
    replies: decoded.value.requests.map((request) => apply(sheet, request)),
    spreadsheetId: id,
  });
};
