// The worker behind stand-ins for connect and approval-gate, for the functions that ask, and two
// spreadsheets as they find them.
import { AnswerTooLarge, given } from "connect/service";
import { withConnect } from "connect/testing";
import type { Answer, ConnectFailure, Sent } from "connect/testing";
import { Layer, Schema } from "effect";
import { askingOf } from "google-suite/testing";
import { serve } from "iii-effect";
import { GateStandIn } from "person-approval/testing";

import { functions, ID } from "./harness.ts";

export const OTHER = "2other_SHEET";

const tab = (sheetId: number, title: string, sheetType = "GRID") => ({
  properties: {
    gridProperties: { columnCount: 26, rowCount: 1000 },
    index: sheetId,
    sheetId,
    sheetType,
    title,
  },
});
const about = (spreadsheetId: string, title: string) => ({
  properties: { locale: "en_US", timeZone: "Etc/GMT", title },
  sheets: [
    tab(0, "Costs"),
    tab(7, "Chart", "OBJECT"),
    tab(9, "Orders", "DATA_SOURCE"),
  ],
  spreadsheetId,
});

export const PROTECTED = {
  description: "Totals",
  editors: { groups: ["team@example.com"], users: ["ada@example.com"] },
  protectedRangeId: 5,
  range: { endColumnIndex: 2, endRowIndex: 5, sheetId: 0 },
};

/** What the first spreadsheet protects, names and filters, and the metadata a search finds in it. */
export interface There {
  /** The spreadsheet a batch's answer brings along, where it is asked for its names and views. */
  readonly after?: object;
  /** Whether that answer is larger than connect hands on. */
  readonly isTooLarge?: boolean;
  /** Whether the look at its charts and filters is. */
  readonly isLookTooLarge?: boolean;
  readonly basicFilter?: object;
  readonly charts?: readonly object[];
  readonly filterViews?: readonly object[];
  readonly metadata?: readonly object[];
  /** The same once a batch is done, where it is another. */
  readonly metadataAfter?: readonly object[];
  readonly namedRanges?: readonly object[];
  readonly protectedRanges?: readonly object[];
  readonly tables?: readonly object[];
  /** What Google answers a batch with. */
  readonly replies?: readonly object[];
}

const isWithAnswer = Schema.is(
  Schema.Struct({ includeSpreadsheetInResponse: Schema.Literal(true) })
);
/** The protected range as it is after any change: Google adds the file's owner. */
const AFTER = {
  sheets: [
    {
      protectedRanges: [
        {
          ...PROTECTED,
          editors: { users: ["owner@example.com", "ada@example.com"] },
        },
        // One whose editors Google keeps from the account.
        {
          protectedRangeId: 6,
          range: PROTECTED.range,
        },
      ],
    },
  ],
};

const afterwards = ({ body, query }: Sent, { after }: There) => {
  if (!isWithAnswer(body)) {
    return;
  }
  if (String(query?.fields).includes("namedRanges")) {
    return after;
  }
  return JSON.stringify(body).includes("deleteProtectedRange")
    ? { sheets: [{}] }
    : AFTER;
};

const isPlaced = Schema.is(Schema.Struct({ location: Schema.Unknown }));
/** The metadata a search finds: with a type of place only what has one, else what is on no line. */
const found = (sent: Sent, metadata: readonly object[]) => {
  const byPlace = JSON.stringify(sent.body).includes("locationType");
  return {
    matchedDeveloperMetadata: metadata.flatMap((developerMetadata) =>
      !byPlace || isPlaced(developerMetadata) ? [{ developerMetadata }] : []
    ),
  };
};

const reply = (sent: Sent, there: There) => {
  if (sent.path.endsWith(":copyTo")) {
    return { sheetId: 555, title: "Copy of Costs" };
  }
  return sent.path.endsWith(":batchUpdate")
    ? given({
        replies: there.replies ?? [
          { addProtectedRange: { protectedRange: PROTECTED } },
        ],
        spreadsheetId: ID,
        updatedSpreadsheet: afterwards(sent, there),
      })
    : {
        spreadsheetId: ID,
        updatedCells: 1,
        updatedColumns: 1,
        updatedRange: "Costs!A1",
        updatedRows: 1,
      };
};

/** Of the first spreadsheet only what is asked for. */
const askedFor = (
  fields: string,
  { basicFilter, charts, filterViews, namedRanges, tables }: There
) =>
  given({
    namedRanges: fields.includes("namedRanges") ? namedRanges : undefined,
    properties: fields.includes("properties(title")
      ? { locale: "en_US", title: "Budget" }
      : undefined,
    sheets: fields.includes("sheets(")
      ? about(ID, "Budget").sheets.map(({ properties }) =>
          given({
            basicFilter:
              properties.sheetId === 0 && fields.includes("basicFilter")
                ? basicFilter
                : undefined,
            charts:
              properties.sheetId === 0 && fields.includes("charts")
                ? charts
                : undefined,
            filterViews:
              properties.sheetId === 0 && fields.includes("filterViews")
                ? filterViews
                : undefined,
            properties,
            tables:
              properties.sheetId === 0 && fields.includes("tables")
                ? tables
                : undefined,
          })
        )
      : undefined,
  });

/** Whether connect would not hand on Google's answer to this for its size. */
const isTooMuch = ({ path, query }: Sent, there: There) =>
  path.endsWith(":batchUpdate")
    ? there.isTooLarge === true
    : there.isLookTooLarge === true &&
      String(query?.fields).startsWith("sheets(charts");

const google = (there: There) => {
  let isDone = false;
  return (sent: Sent): Answer | ConnectFailure => {
    if (sent.path.endsWith("developerMetadata:search")) {
      const { metadata = [], metadataAfter = metadata } = there;
      if (there.metadataAfter === undefined && isDone && metadata.length > 0) {
        return { body: { error: { code: 503 } }, status: 503 };
      }
      return {
        body: found(sent, isDone ? metadataAfter : metadata),
        status: 200,
      };
    }
    isDone ||= sent.path.endsWith(":batchUpdate");
    if (isTooMuch(sent, there)) {
      return new AnswerTooLarge({
        bytes: 11_000_000,
        most: 10_485_760,
        service: "google-sheets",
      });
    }
    if (sent.method !== "GET") {
      return { body: reply(sent, there), status: 200 };
    }
    const { protectedRanges = [PROTECTED] } = there;
    const fields = String(sent.query?.fields);
    if (
      !fields.startsWith("spreadsheetId") &&
      !fields.startsWith("sheets(prot")
    ) {
      return { body: askedFor(fields, there), status: 200 };
    }
    if (sent.query?.fields === "sheets(protectedRanges)") {
      return { body: { sheets: [{}, { protectedRanges }] }, status: 200 };
    }
    return {
      body: sent.path.endsWith(OTHER)
        ? about(OTHER, "Shared plan")
        : about(ID, "Budget"),
      status: 200,
    };
  };
};

const gate = new GateStandIn();
export const asking = askingOf(gate, (there: There = {}) =>
  withConnect(Layer.mergeAll(functions(), serve(gate.consume)), google(there), {
    caller: { worker: "harness" },
  })
);
export const { asked, linesOf } = asking;
