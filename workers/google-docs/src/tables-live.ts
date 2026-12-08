// The handlers of table rows, columns and cells: one batchUpdate request each, the table named by
// a location of its start.
import { implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import { at, fieldsOf, one } from "./batch.ts";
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
} from "./tables.ts";

interface TableInput {
  readonly table_start_index: number;
  readonly tab_id?: string | undefined;
  readonly segment_id?: string | undefined;
}

const startOf = (input: TableInput) => at(input.table_start_index, input);

// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request#TableCellLocation
const cellOf = (input: TableInput, row: number, column: number) => ({
  columnIndex: column,
  rowIndex: row,
  tableStartLocation: startOf(input),
});

// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request#TableRange
const blockOf = (
  input: TableInput & {
    readonly row: number;
    readonly column: number;
    readonly row_span: number;
    readonly column_span: number;
  }
) => ({
  columnSpan: input.column_span,
  rowSpan: input.row_span,
  tableCellLocation: cellOf(input, input.row, input.column),
});

export const insertTableRowLive = implement(insertTableRow, (input) =>
  one(input, {
    insertTableRow: {
      insertBelow: input.above !== true,
      tableCellLocation: cellOf(input, input.row, 0),
    },
  })
);

export const deleteTableRowLive = implement(deleteTableRow, (input) =>
  one(input, {
    deleteTableRow: { tableCellLocation: cellOf(input, input.row, 0) },
  })
);

export const insertTableColumnLive = implement(insertTableColumn, (input) =>
  one(input, {
    insertTableColumn: {
      insertRight: input.left !== true,
      tableCellLocation: cellOf(input, 0, input.column),
    },
  })
);

export const deleteTableColumnLive = implement(deleteTableColumn, (input) =>
  one(input, {
    deleteTableColumn: { tableCellLocation: cellOf(input, 0, input.column) },
  })
);

export const mergeTableCellsLive = implement(mergeTableCells, (input) =>
  one(input, { mergeTableCells: { tableRange: blockOf(input) } })
);

export const unmergeTableCellsLive = implement(unmergeTableCells, (input) =>
  one(input, { unmergeTableCells: { tableRange: blockOf(input) } })
);

export const updateTableCellStyleLive = implement(
  updateTableCellStyle,
  (input) =>
    one(input, {
      updateTableCellStyle: {
        fields: fieldsOf(input.style, input.fields),
        tableCellStyle: input.style,
        ...(input.row === undefined || input.column === undefined
          ? { tableStartLocation: startOf(input) }
          : {
              tableRange: blockOf({
                ...input,
                column: input.column,
                column_span: input.column_span ?? 1,
                row: input.row,
                row_span: input.row_span ?? 1,
              }),
            }),
      },
    })
);

export const updateTableColumnsLive = implement(updateTableColumns, (input) =>
  one(input, {
    updateTableColumnProperties: {
      fields: fieldsOf(input.style, input.fields),
      tableColumnProperties: input.style,
      tableStartLocation: startOf(input),
      ...given({ columnIndices: input.columns }),
    },
  })
);

export const updateTableRowStyleLive = implement(updateTableRowStyle, (input) =>
  one(input, {
    updateTableRowStyle: {
      fields: fieldsOf(input.style, input.fields),
      tableRowStyle: input.style,
      tableStartLocation: startOf(input),
      ...given({ rowIndices: input.rows }),
    },
  })
);

export const pinTableHeaderRowsLive = implement(pinTableHeaderRows, (input) =>
  one(input, {
    pinTableHeaderRows: {
      pinnedHeaderRowsCount: input.count,
      tableStartLocation: startOf(input),
    },
  })
);

export const tableHandlers = [
  insertTableRowLive,
  deleteTableRowLive,
  insertTableColumnLive,
  deleteTableColumnLive,
  mergeTableCellsLive,
  unmergeTableCellsLive,
  updateTableCellStyleLive,
  updateTableColumnsLive,
  updateTableRowStyleLive,
  pinTableHeaderRowsLive,
] as const;
