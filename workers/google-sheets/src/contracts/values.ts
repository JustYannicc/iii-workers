// The values of a spreadsheet's cells: read, written, appended and cleared, by A1 range or by
// data filter (a grid range, or where developer metadata is attached).
import { Schema } from "effect";
import { reads } from "google-suite";
import { askingWithTotals, change, IN_HISTORY } from "google-suite/asking";
import { between } from "google-suite/words";
import { defineFunction } from "iii-effect/contract";
import {
  approvalLine,
  cut,
  elseTotals,
  exact,
  exactList,
  joined,
  line,
  named,
  nothing,
  takesOnly,
} from "person-approval/line";
import type { Said } from "person-approval/line";

import {
  account,
  Cleared,
  DataFilter,
  DataFilters,
  date_time_render_option,
  edited_spreadsheet_id,
  Failure,
  major_dimension,
  Range,
  Ranges,
  reachingFormulas,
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
  ...reads,
  description: "Reads the values of one range of a spreadsheet.",
  error: Failure,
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
  ...reads,
  description:
    "Reads the values of several ranges of a spreadsheet at once, answered in the order asked. The cell cap is shared by all of them.",
  error: Failure,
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
  ...reads,
  description:
    "Reads the values that data filters select: an A1 range, a grid range by numbers, or the rows, columns or tabs developer metadata is attached to. Answered in Google's order, one range per match; the cell cap is shared.",
  error: Failure,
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

/** Every cell, or, where they do not fit, how many there are; a formula that may send cells always whole. */
const typedLine = (input: {
  readonly account?: string;
  readonly major_dimension?: "COLUMNS" | "ROWS";
  readonly range: string;
  readonly rows: typeof WrittenRows.Type;
  readonly spreadsheet_title: string;
}) => {
  const actsFor = { account: input.account };
  const formulas = reachingFormulas(input.rows);
  const others = input.rows
    .flat()
    .flatMap((cell) =>
      cell === null || formulas.some((formula) => formula === cell)
        ? []
        : [String(cell)]
    );
  const reaching =
    formulas.length === 0
      ? []
      : [
          line`the formula${formulas.length === 1 ? nothing : line`s`} ${exactList(formulas)}, which may send cells out`,
        ];
  const where = (sheet: Said) =>
    line`Type into ${exact(input.range)} ${sheet} ${exact(input.spreadsheet_title)}, over what is there${input.major_dimension === "COLUMNS" ? line`, column by column` : nothing}`;
  return elseTotals(
    approvalLine(
      line`${where(line`of the Google Sheet`)}: ${between([...reaching, ...(others.length === 0 ? [] : [joined(others.map(cut))])], line`; `)}`,
      actsFor
    ),
    {
      actsFor,
      always: line`${where(line`in Sheet`)}${reaching.length === 0 ? nothing : line`: ${joined(reaching)}`}`,
      parts: [named(others, formulas.length === 0 ? "cell" : "other cell")],
    }
  );
};

/**
 * What a formula sends and to whom cannot be told for every function a spreadsheet may have, so
 * this is a send, and the person reads the formulas before one runs.
 */
export const { contract: updateAnyFormula, describe: describeAnyFormula } =
  askingWithTotals({
    description:
      "Overwrites the cells of one range as if typed, with formulas that may reach outside the spreadsheet: IMAGE, IMPORTRANGE, IMPORTXML and the like, a script's function, or a name in another language.",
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
