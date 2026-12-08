// Table rows, columns and cells on a test worker with a stand-in for connect: each names the table
// by a location of its start, and rows and columns from 0.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  deleteTableColumn,
  deleteTableRow,
  insertTableColumn,
  insertTableRow,
  mergeTableCells,
  pinTableHeaderRows,
  unmergeTableCells,
  updateTableCellStyle,
  updateTableColumns,
  updateTableRowStyle,
} from "../src/contracts.ts";
import { once } from "./fixture.ts";

const start = { index: 10 };
const table = { document_id: "doc1", table_start_index: 10 };

await test("rows go below unless above is asked, columns right unless left", async () => {
  const below = await once(insertTableRow, { ...table, row: 1 });
  assert.deepEqual(below.request, {
    insertTableRow: {
      insertBelow: true,
      tableCellLocation: {
        columnIndex: 0,
        rowIndex: 1,
        tableStartLocation: start,
      },
    },
  });
  const left = await once(insertTableColumn, {
    ...table,
    column: 2,
    left: true,
    tab_id: "t.0",
  });
  assert.deepEqual(left.request, {
    insertTableColumn: {
      insertRight: false,
      tableCellLocation: {
        columnIndex: 2,
        rowIndex: 0,
        tableStartLocation: { index: 10, tabId: "t.0" },
      },
    },
  });
  const row = await once(deleteTableRow, { ...table, row: 0 });
  assert.deepEqual(row.request, {
    deleteTableRow: {
      tableCellLocation: {
        columnIndex: 0,
        rowIndex: 0,
        tableStartLocation: start,
      },
    },
  });
  const column = await once(deleteTableColumn, { ...table, column: 1 });
  assert.deepEqual(column.request, {
    deleteTableColumn: {
      tableCellLocation: {
        columnIndex: 1,
        rowIndex: 0,
        tableStartLocation: start,
      },
    },
  });
});

await test("merging and unmerging name a rectangle of cells", async () => {
  const block = { column: 0, column_span: 2, row: 0, row_span: 1 };
  const range = {
    columnSpan: 2,
    rowSpan: 1,
    tableCellLocation: {
      columnIndex: 0,
      rowIndex: 0,
      tableStartLocation: start,
    },
  };
  const merged = await once(mergeTableCells, { ...table, ...block });
  assert.deepEqual(merged.request, { mergeTableCells: { tableRange: range } });
  const split = await once(unmergeTableCells, { ...table, ...block });
  assert.deepEqual(split.request, { unmergeTableCells: { tableRange: range } });
});

await test("cell style goes to a rectangle, or to every cell without row and column", async () => {
  const style = { backgroundColor: { color: { rgbColor: { red: 1 } } } };
  const one = await once(updateTableCellStyle, {
    ...table,
    column: 1,
    row: 1,
    style,
  });
  assert.deepEqual(one.request, {
    updateTableCellStyle: {
      fields: "backgroundColor",
      tableCellStyle: style,
      tableRange: {
        columnSpan: 1,
        rowSpan: 1,
        tableCellLocation: {
          columnIndex: 1,
          rowIndex: 1,
          tableStartLocation: start,
        },
      },
    },
  });
  const all = await once(updateTableCellStyle, { ...table, style });
  assert.deepEqual(all.request, {
    updateTableCellStyle: {
      fields: "backgroundColor",
      tableCellStyle: style,
      tableStartLocation: start,
    },
  });
  const half = await once(updateTableCellStyle, { ...table, row: 1, style });
  assert.equal(half.result._tag, "Failure");
  assert.equal(half.sent.length, 0);
});

await test("column widths, row heights and pinned rows name the table's start", async () => {
  const widths = await once(updateTableColumns, {
    ...table,
    columns: [0],
    style: { width: { magnitude: 120, unit: "PT" }, widthType: "FIXED_WIDTH" },
  });
  assert.deepEqual(widths.request, {
    updateTableColumnProperties: {
      columnIndices: [0],
      fields: "width,widthType",
      tableColumnProperties: {
        width: { magnitude: 120, unit: "PT" },
        widthType: "FIXED_WIDTH",
      },
      tableStartLocation: start,
    },
  });
  const rows = await once(updateTableRowStyle, {
    ...table,
    style: { minRowHeight: { magnitude: 30, unit: "PT" } },
  });
  assert.deepEqual(rows.request, {
    updateTableRowStyle: {
      fields: "minRowHeight",
      tableRowStyle: { minRowHeight: { magnitude: 30, unit: "PT" } },
      tableStartLocation: start,
    },
  });
  const pinned = await once(pinTableHeaderRows, { ...table, count: 1 });
  assert.deepEqual(pinned.request, {
    pinTableHeaderRows: { pinnedHeaderRowsCount: 1, tableStartLocation: start },
  });
});
