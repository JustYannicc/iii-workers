// The worker behind stand-ins for connect and approval-gate, for the functions that ask, and two
// spreadsheets as they find them.
import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Layer } from "effect";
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

/** What the first spreadsheet protects. */
export interface There {
  readonly protectedRanges?: readonly object[];
}

const reply = (sent: Sent) => {
  if (sent.path.endsWith(":copyTo")) {
    return { sheetId: 555, title: "Copy of Costs" };
  }
  return sent.path.endsWith(":batchUpdate")
    ? {
        replies: [{ addProtectedRange: { protectedRange: PROTECTED } }],
        spreadsheetId: ID,
      }
    : {
        spreadsheetId: ID,
        updatedCells: 1,
        updatedColumns: 1,
        updatedRange: "Costs!A1",
        updatedRows: 1,
      };
};

const google =
  ({ protectedRanges = [PROTECTED] }: There) =>
  (sent: Sent): Answer => {
    if (sent.method !== "GET") {
      return { body: reply(sent), status: 200 };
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

const gate = new GateStandIn();
export const asking = askingOf(gate, (there: There = {}) =>
  withConnect(Layer.mergeAll(functions(), serve(gate.consume)), google(there), {
    caller: { worker: "harness" },
  })
);
export const { asked, linesOf } = asking;
