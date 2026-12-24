/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The protected ranges of a spreadsheet as Google has them now.
import { Effect, Schema } from "effect";

import { SPREADSHEET } from "./google.ts";
import { service } from "./service.ts";

const Emails = Schema.optionalKey(Schema.Array(Schema.String));
const Index = Schema.optionalKey(Schema.Int);
// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/sheets#ProtectedRange
const ProtectedRange = Schema.Struct({
  description: Schema.optionalKey(Schema.String),
  editors: Schema.optionalKey(
    Schema.Struct({
      domainUsersCanEdit: Schema.optionalKey(Schema.Boolean),
      groups: Emails,
      users: Emails,
    })
  ),
  namedRangeId: Schema.optionalKey(Schema.String),
  protectedRangeId: Schema.Int,
  range: Schema.optionalKey(
    Schema.Struct({
      endColumnIndex: Index,
      endRowIndex: Index,
      sheetId: Index,
      startColumnIndex: Index,
      startRowIndex: Index,
    })
  ),
  tableId: Schema.optionalKey(Schema.String),
  unprotectedRanges: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  warningOnly: Schema.optionalKey(Schema.Boolean),
});
export type ProtectedRange = typeof ProtectedRange.Type;
export const Protected = Schema.Struct({
  sheets: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        protectedRanges: Schema.optionalKey(Schema.Array(ProtectedRange)),
      })
    )
  ),
});

export const PROTECTED_FIELDS = "sheets(protectedRanges)";
export const rangesOf = ({ sheets = [] }: typeof Protected.Type) =>
  sheets.flatMap((sheet) => sheet.protectedRanges ?? []);

export const protectedRanges = (account: string | undefined, id: string) =>
  service
    .send({
      account,
      method: "GET",
      params: { spreadsheetId: id },
      path: SPREADSHEET,
      query: { fields: PROTECTED_FIELDS, includeGridData: false },
    })
    .pipe(service.as(Protected), Effect.map(rangesOf));
