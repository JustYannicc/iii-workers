// The values of a spreadsheet's cells: read, written, appended and cleared, by A1 range or by
// data filter (a grid range, or where developer metadata is attached).
import { Schema } from "effect";
import { reads } from "google-suite";
import { askingWithTotals, change, IN_HISTORY } from "google-suite/asking";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { typedLine } from "./formula-lines.ts";
import {
  account,
  Cleared,
  DataFilter,
  DataFilters,
  date_time_render_option,
  edited_spreadsheet_id,
  Failure,
  ReadFailure,
  major_dimension,
  Range,
  Ranges,
  spreadsheet_id,
  spreadsheet_title,
  staysInSheet,
  Updated,
  UpdatedAll,
  value_input_option,
  value_render_option,
  Values,
  WrittenRows,
} from "./shared.ts";

export const getValues = defineFunction({
  title: "Read a range",
  ...reads,
  description: "Reads the values of one range of a spreadsheet.",
  error: ReadFailure,
  id: "google-sheets::values::get",
  input: Schema.Struct({
    account,
    date_time_render_option,
    major_dimension,
    range: Range,
    spreadsheet_id,
    value_render_option,
  }),
  output: Values,
});

export const batchGetValues = defineFunction({
  title: "Read several ranges",
  ...reads,
  description:
    "Reads the values of several ranges of a spreadsheet at once, answered in the order asked. The cell cap is shared by all of them.",
  error: ReadFailure,
  id: "google-sheets::values::batch-get",
  input: Schema.Struct({
    account,
    date_time_render_option,
    major_dimension,
    ranges: Ranges,
    spreadsheet_id,
    value_render_option,
  }),
  output: Schema.Struct({ ranges: Schema.Array(Values) }),
});

export const batchGetValuesByDataFilter = defineFunction({
  title: "Read selected values",
  ...reads,
  description:
    "Reads the values that data filters select: an A1 range, a grid range by numbers, or the rows, columns or tabs developer metadata is attached to. Answered in Google's order, one range per match; the cell cap is shared.",
  error: ReadFailure,
  id: "google-sheets::values::batch-get-by-data-filter",
  input: takesOnly(
    Schema.Struct({
      account,
      data_filters: DataFilters,
      date_time_render_option,
      major_dimension,
      spreadsheet_id,
      value_render_option,
    })
  ),
  output: Schema.Struct({ ranges: Schema.Array(Values) }),
});

export const updateValues = change({
  title: "Write a range",
  description:
    "Overwrites the cells of one range of a spreadsheet with rows of values, starting at its first cell. A range's first cell is enough.",
  error: Failure,
  id: "google-sheets::values::update",
  input: Schema.Struct({
    account,
    major_dimension,
    range: Range,
    rows: WrittenRows,
    spreadsheet_id: edited_spreadsheet_id,
    value_input_option,
  }).check(staysInSheet),
  output: Updated,
});

/**
 * What a formula sends and to whom cannot be told for every function a spreadsheet may have, so
 * this is a send, and the person reads the formulas before one runs.
 */
export const { contract: updateAnyFormula, describe: describeAnyFormula } =
  askingWithTotals({
    title: "Write formulas that reach outside",
    description:
      "Overwrites the cells of one range as if typed, with formulas that may reach outside the spreadsheet: IMAGE, IMPORTRANGE, IMPORTXML and the like, a script's function, or a name in another language. Write an address out in the formula where you can: the person reads where it leads, and of one that cells put together that nobody can judge it.",
    error: Failure,
    id: "google-sheets::values::update-any-formula",
    input: Schema.Struct({
      account,
      major_dimension,
      // Google takes the first tab for cells without one, which the line could not name.
      range: Range.check(
        Schema.isPattern(/.!./u, {
          message:
            "name the tab the cells are on, such as Costs!B2: without one it is the first tab that shows, which the person approving it would not read",
        })
      ).annotate({
        description:
          "The tab and its cells, such as Sheet1!A1:D20 or 'My tab'!B2 (quote a tab name with spaces).",
      }),
      rows: WrittenRows,
      spreadsheet_id: edited_spreadsheet_id,
      spreadsheet_title,
    }),
    line: typedLine,
    output: Updated,
  });

export const batchUpdateValues = change({
  title: "Write several ranges",
  description:
    "Overwrites the cells of several ranges of a spreadsheet in one request.",
  error: Failure,
  id: "google-sheets::values::batch-update",
  input: Schema.Struct({
    account,
    data: Schema.Array(
      Schema.Struct({ major_dimension, range: Range, rows: WrittenRows })
    ).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
    spreadsheet_id: edited_spreadsheet_id,
    value_input_option,
  }).check(staysInSheet),
  output: UpdatedAll,
});

export const batchUpdateValuesByDataFilter = change({
  title: "Write selected values",
  description:
    "Overwrites the cells each data filter selects, starting at its first cell, in one request.",
  error: Failure,
  id: "google-sheets::values::batch-update-by-data-filter",
  input: Schema.Struct({
    account,
    data: Schema.Array(
      Schema.Struct({
        data_filter: DataFilter,
        major_dimension,
        rows: WrittenRows,
      })
    ).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
    spreadsheet_id: edited_spreadsheet_id,
    value_input_option,
  }).check(staysInSheet),
  output: UpdatedAll,
});

export const appendValues = change({
  title: "Add rows",
  description:
    "Adds rows after the last row of the table in range: a tab's name, or the table's range. The rows go below whatever table Google finds there.",
  error: Failure,
  id: "google-sheets::values::append",
  input: Schema.Struct({
    account,
    insert_data_option: Schema.optionalKey(
      Schema.Literals(["INSERT_ROWS", "OVERWRITE"]).annotate({
        description:
          "INSERT_ROWS (unless given): new rows are inserted, moving what is below down. OVERWRITE: written over the cells after the table.",
      })
    ),
    range: Range,
    rows: WrittenRows,
    spreadsheet_id: edited_spreadsheet_id,
    value_input_option,
  }).check(staysInSheet),
  output: Schema.Struct({
    ...Updated.fields,
    table_range: Schema.NullOr(Schema.String).annotate({
      description:
        "The table found before the rows were added; null when none.",
    }),
  }),
});

export const clearValues = change({
  title: "Clear a range",
  description:
    "Empties the cells of one range of a spreadsheet. Their formatting stays.",
  error: Failure,
  id: "google-sheets::values::clear",
  input: Schema.Struct({
    account,
    range: Range,
    spreadsheet_id: edited_spreadsheet_id,
  }),
  keeps: IN_HISTORY,
  output: Schema.Struct({
    cleared_range: Schema.String,
    spreadsheet_id: Schema.String,
  }),
});

export const batchClearValues = change({
  title: "Clear several ranges",
  description:
    "Empties the cells of several ranges of a spreadsheet in one request. Their formatting stays.",
  error: Failure,
  id: "google-sheets::values::batch-clear",
  input: Schema.Struct({
    account,
    ranges: Ranges,
    spreadsheet_id: edited_spreadsheet_id,
  }),
  keeps: IN_HISTORY,
  output: Cleared,
});

export const batchClearValuesByDataFilter = change({
  title: "Clear selected values",
  description:
    "Empties the cells data filters select, in one request. Their formatting stays.",
  error: Failure,
  id: "google-sheets::values::batch-clear-by-data-filter",
  input: Schema.Struct({
    account,
    data_filters: DataFilters,
    spreadsheet_id: edited_spreadsheet_id,
  }),
  keeps: IN_HISTORY,
  output: Cleared,
});
